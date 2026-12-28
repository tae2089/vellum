import { isVerticalTextDirection } from "../docx-table-borders.js";
import type { DocxParagraph, DocxTable, DocxTableCell } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

/** Wide enough that no line of a `w:noWrap` cell is broken. */
const UNWRAPPED_PT = 10_000;
/** A column gives room to a `w:noWrap` one down to this width. */
const COLUMN_FLOOR_PT = 36;

type Measure = (paragraph: DocxParagraph, width: number) => { lines: Array<{ width: number }> };

/** The width a paragraph needs to stay on the lines its author broke. */
function unwrappedWidth(paragraph: DocxParagraph, measure: Measure): number {
  // Distributed or justified lines would stretch over the whole measuring width.
  const natural: DocxParagraph = { ...paragraph, align: "left" };
  const text = Math.max(0, ...measure(natural, UNWRAPPED_PT).lines.map((line) => line.width));
  const first = Math.max(0, paragraph.firstLineIndent ?? 0);
  return text + paragraph.indentLeft + (paragraph.indentRight ?? 0) + first;
}

function cellNeed(cell: DocxTableCell, cellPad: number, measure: Measure): number {
  if (!cell.noWrap || cell.vMerge === "continue" || isVerticalTextDirection(cell.textDirection))
    return 0;
  const text = Math.max(0, ...cell.paragraphs.map((p) => unwrappedWidth(p, measure)));
  const sides = (cell.margins?.left ?? cellPad) + (cell.margins?.right ?? cellPad);
  return text > 0 ? text + sides + 1 : 0;
}

/** Each column's width once every `w:noWrap` cell has room; a span widens its last column. */
function wanted(
  table: DocxTable,
  widths: readonly number[],
  cellPad: number,
  measure: Measure,
): number[] {
  const want = [...widths];
  table.rows.forEach((row, r) => {
    let column = table.rowGridBefore?.[r] ?? 0;
    for (const cell of row) {
      const last = column + cell.colSpan - 1;
      const span = widths.slice(column, last + 1).reduce((s, w) => s + w, 0);
      const extra = cellNeed(cell, cellPad, measure) + (table.cellSpacing ?? 0) - span;
      const width = widths[last];
      if (width !== undefined) want[last] = Math.max(want[last] ?? 0, width + extra);
      column += cell.colSpan;
    }
  });
  return want;
}

export function tableLayoutMode(tblPr: string): Pick<DocxTable, "fixedLayout"> {
  const layout = matchTagBlocks(tblPr, "w:tblLayout")[0]?.header ?? "";
  return getXmlAttr(layout, "w:type") === "fixed" ? { fixedLayout: true } : {};
}

const total = (values: readonly number[]) => values.reduce((s, v) => s + v, 0);

/**
 * Word widens a column of an auto-fitted table so that a `w:noWrap` cell keeps its
 * line (#3445). The table grows up to the text width, then the other columns give
 * room. Text that still does not fit wraps rather than covering its neighbour.
 */
export function widenForNoWrap(
  table: DocxTable,
  widths: number[],
  contentWidth: number,
  cellPad: number,
  measure: Measure,
): number[] {
  if (table.fixedLayout || !table.rows.some((row) => row.some((cell) => cell.noWrap)))
    return widths;
  const want = wanted(table, widths, cellPad, measure);
  const over = total(want) - Math.max(total(widths), contentWidth);
  if (over <= 0) return want;
  const spare = want.map((w, i) => (w > (widths[i] ?? 0) ? 0 : Math.max(0, w - COLUMN_FLOOR_PT)));
  const given = Math.min(over, total(spare));
  const grown = want.map((w, i) => Math.max(0, w - (widths[i] ?? 0)));
  const cut = (over - given) / (total(grown) || 1);
  return want.map(
    (w, i) => w - (given ? (given * (spare[i] ?? 0)) / total(spare) : 0) - cut * (grown[i] ?? 0),
  );
}
