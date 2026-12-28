import { sameParagraphBorders } from "../docx-paragraph-borders.js";
import { layoutDocxTable, type TableLayoutCallbacks } from "../docx-table-layout.js";
import type { DocxBlock, DocxParagraph, DocxTable } from "../docx-types.js";

export type LayoutParagraph = TableLayoutCallbacks["layoutParagraph"];

export function paragraphSpacing(
  block: DocxParagraph,
  adjacent: DocxBlock | undefined,
  edge: "before" | "after",
) {
  if (
    block.contextualSpacing &&
    adjacent?.kind === "paragraph" &&
    block.styleId === adjacent.styleId
  )
    return 0;
  return edge === "before" ? block.spaceBefore : block.spaceAfter;
}

function tableLeadHeight(table: DocxTable, width: number, layout: LayoutParagraph): number {
  if (table.floating || !table.rows.length) return 0;
  // A repeated header and the first body row start together; later rows can flow normally.
  const count = Math.min(table.rows.length, (table.headerRowCount ?? 0) + 1);
  let height = 0;
  layoutDocxTable(
    { ...table, rows: table.rows.slice(0, count), headerRowCount: 0 },
    {
      startX: 0,
      contentWidth: width,
      marginTop: 0,
      bottomLimit: Number.MAX_SAFE_INTEGER,
      getY: () => height,
      setY: (y) => {
        height = y;
      },
      newPage: () => {},
      pushCell: () => {},
      recordLines: () => {},
      layoutParagraph: layout,
    },
  );
  return height;
}

function gapAfter(left: DocxParagraph, right: DocxBlock) {
  const after = paragraphSpacing(left, right, "after");
  if (right.kind !== "paragraph") return after + (left.borders?.bottom?.spacePt ?? 0);
  const both = after + paragraphSpacing(right, left, "before");
  const joined =
    right.borders &&
    sameParagraphBorders(left.borders, right.borders) &&
    left.indentLeft === right.indentLeft &&
    left.indentRight === right.indentRight &&
    left.firstLineIndent === right.firstLineIndent;
  return joined
    ? both
    : both + (left.borders?.bottom?.spacePt ?? 0) + (right.borders?.top?.spacePt ?? 0);
}

export function keepNextGroupHeight(
  block: DocxParagraph,
  following: readonly DocxBlock[],
  width: number,
  ownHeight: number,
  maxGroupHeight: number,
  layout: LayoutParagraph,
): number {
  let total = ownHeight;
  let previous = block;
  for (const next of following) {
    if (total > maxGroupHeight) break;
    if (next.kind === "table") {
      total += gapAfter(previous, next) + tableLeadHeight(next, width, layout);
      break;
    }
    if (next.kind !== "paragraph" || next.pageBreakBefore || next.frame) break;
    const laid = layout(next, 0, 0, width);
    const nextHeight =
      next.keepNext || next.keepLines ? laid.totalHeight : (laid.lines[0]?.height ?? 16);
    total += gapAfter(previous, next) + nextHeight;
    if (!next.keepNext) break;
    previous = next;
  }
  return total;
}
