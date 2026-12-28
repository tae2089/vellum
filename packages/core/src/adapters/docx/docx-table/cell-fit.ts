import type { LayoutLine } from "../docx-layout-types.js";
import type { DocxParagraph } from "../docx-types.js";

/** Wide enough that `w:tcFitText` text is measured on one line. */
const UNWRAPPED_PT = 10_000;

type Layout = (
  paragraph: DocxParagraph,
  width: number,
) => { lines: LayoutLine[]; totalHeight: number };

function scaled(paragraph: DocxParagraph, share: number): DocxParagraph {
  return {
    ...paragraph,
    runs: paragraph.runs.map((run) => ({
      ...run,
      style: {
        ...run.style,
        charScalePct: Math.max(1, Math.floor((run.style.charScalePct ?? 100) * share)),
      },
    })),
  };
}

/**
 * The layout of a cell paragraph under `w:tcFitText` (#2479) or, where wrapping
 * would hide text, `w:noWrap` (#3445).
 */
export function fitCellParagraph(
  cell: { noWrap?: boolean; fitText?: boolean },
  paragraph: DocxParagraph,
  width: number,
  layout: Layout,
  keepLine = false,
) {
  const laid = layout(paragraph, width);
  // Set where wrapping would cut text off: a vertical cell (wrapped columns leave its side)
  // and an exactly tall row.
  if (!cell.fitText && !(cell.noWrap && keepLine)) return laid;
  // Measured left-aligned: distributed lines would take the whole measuring width.
  const unwrapped = layout({ ...paragraph, align: "left" }, UNWRAPPED_PT);
  const needed = Math.max(0, ...unwrapped.lines.map((line) => line.width));
  if (needed <= width) return laid;
  // Text that does not fit is squeezed to the cell, or laid as wide as it needs.
  return cell.fitText
    ? layout(scaled(paragraph, width / needed), width)
    : layout(paragraph, needed + 1);
}
