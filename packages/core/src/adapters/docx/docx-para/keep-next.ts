import type { LayoutLine } from "../docx-layout-types.js";
import { sameParagraphBorders } from "../docx-paragraph-borders.js";
import { cellLead, rowMayBreak } from "../docx-table/row-break.js";
import { layoutDocxTable, type TableLayoutCallbacks } from "../docx-table-layout.js";
import type { DocxBlock, DocxParagraph, DocxTable } from "../docx-types.js";
import { linesToStart } from "./widow-control.js";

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
  const cells: LayoutLine[][] = [];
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
      recordLines: (lines) => {
        cells.push(lines);
      },
      layoutParagraph: layout,
    },
  );
  const last = count - 1;
  if (!rowMayBreak(table, last)) return height;
  // A row that may break only has to show its first lines.
  const lead = cells
    .filter(([first]) => first?.tableCell?.row === last)
    .map((lines) => cellLead(lines));
  return lead.length ? Math.min(height, Math.max(...lead)) : height;
}

function gapAfter(left: DocxParagraph, right: DocxBlock, addSpacing: boolean) {
  const after = paragraphSpacing(left, right, "after");
  if (right.kind !== "paragraph") return after + (left.borders?.bottom?.spacePt ?? 0);
  const before = paragraphSpacing(right, left, "before");
  const both = addSpacing ? after + before : Math.max(after, before);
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

/** The height of the lines a paragraph must show before it may go on to the next page. */
function leadHeight(lines: readonly LayoutLine[], paragraph: DocxParagraph): number {
  if (!lines.length) return 16;
  const count = linesToStart(lines.length, paragraph.widowControl);
  return lines.slice(0, count).reduce((sum, line) => sum + line.height, 0);
}

export function keepNextGroupHeight(
  block: DocxParagraph,
  following: readonly DocxBlock[],
  width: number,
  ownHeight: number,
  maxGroupHeight: number,
  layout: LayoutParagraph,
  addSpacing = false,
): number {
  let total = ownHeight;
  let previous = block;
  for (const next of following) {
    if (total > maxGroupHeight) break;
    if (next.kind === "table") {
      total += gapAfter(previous, next, addSpacing) + tableLeadHeight(next, width, layout);
      break;
    }
    if (next.kind !== "paragraph" || next.pageBreakBefore || next.frame) break;
    const laid = layout(next, 0, 0, width);
    const nextHeight =
      next.keepNext || next.keepLines ? laid.totalHeight : leadHeight(laid.lines, next);
    total += gapAfter(previous, next, addSpacing) + nextHeight;
    if (!next.keepNext) break;
    previous = next;
  }
  return total;
}
