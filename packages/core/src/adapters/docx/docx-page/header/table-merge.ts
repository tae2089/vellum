import type { LayoutLine, LayoutParagraphBox } from "../../docx-layout-types.js";
import { borderBoxes } from "./border-boxes.js";
import { rowCells } from "./table-layout.js";

export interface HeaderTableRowRecord {
  spec: string;
  rowTop: number;
  rowBottom: number;
  lines: LayoutLine[];
  boxes: LayoutParagraphBox[];
}

export function attachHeaderBorders(
  tableRows: HeaderTableRowRecord[],
  paraBoxes: LayoutParagraphBox[],
  borders: readonly string[],
  hasCells: boolean,
  rowTop: number,
  rowBottom: number,
  rowHeight: number | undefined,
  line: LayoutLine,
): void {
  const boxes = borders.flatMap((spec) => {
    const added = borderBoxes(spec, rowHeight ? { ...line, y: rowTop, height: rowHeight } : line);
    paraBoxes.push(...added);
    return added;
  });
  const tableSpec = borders.find((b) => b.split("|")[0]);
  if (tableSpec) tableRows.push({ spec: tableSpec, rowTop, rowBottom, lines: [line], boxes });
  else if (hasCells && tableRows.length > 0) tableRows.at(-1)?.lines.push(line);
}

function columnAtX(cols: ReturnType<typeof rowCells>, x: number) {
  return cols.find((c) => Math.abs(c.x - x) < 0.5);
}

function suppressRowMergedBorders(
  row: HeaderTableRowRecord,
  cols: ReturnType<typeof rowCells>,
  prevCols: ReturnType<typeof rowCells> | undefined,
  nextCols: ReturnType<typeof rowCells> | undefined,
): void {
  for (let c = 0; c < cols.length; c++) {
    const col = cols[c];
    const box = row.boxes[c];
    if (!col || !box?.borders) continue;
    const prevMerge = prevCols ? columnAtX(prevCols, col.x)?.vMerge : undefined;
    const nextMerge = nextCols ? columnAtX(nextCols, col.x)?.vMerge : undefined;
    if (col.vMerge === "c" && (prevMerge === "r" || prevMerge === "c")) delete box.borders.top;
    if ((col.vMerge === "r" || col.vMerge === "c") && nextMerge === "c") delete box.borders.bottom;
  }
}

function findMergedEndRow(
  parsed: ReturnType<typeof rowCells>[],
  startRow: number,
  x: number,
): number {
  let endRow = startRow;
  while (endRow + 1 < parsed.length && columnAtX(parsed[endRow + 1] ?? [], x)?.vMerge === "c") {
    endRow += 1;
  }
  return endRow;
}

function alignRowCells(
  rows: HeaderTableRowRecord[],
  parsed: ReturnType<typeof rowCells>[],
  rowIdx: number,
  extraLines: LayoutLine[],
): void {
  const row = rows[rowIdx];
  const cols = parsed[rowIdx];
  if (!row || !cols) return;
  for (const col of cols) {
    if (col.vMerge === "c" || (col.vAlign !== "center" && col.vAlign !== "bottom")) continue;
    const endRow = col.vMerge === "r" ? findMergedEndRow(parsed, rowIdx, col.x) : rowIdx;
    const lastRow = rows[endRow];
    if (lastRow) shiftCellRuns(row, col, lastRow.rowBottom, extraLines);
  }
}

function shiftCellRuns(
  row: HeaderTableRowRecord,
  col: ReturnType<typeof rowCells>[number],
  spanBottom: number,
  extraLines: LayoutLine[],
): void {
  const spanTop = row.rowTop + col.top;
  const innerBottom = spanBottom - col.bottom;
  const xMin = col.x - 0.5;
  const xMax = col.x + col.width + 0.5;
  const inCol = (run: LayoutLine["runs"][number]) => run.x >= xMin && run.x < xMax;
  const hitLines = row.lines.filter((line) => line.runs.some(inCol));
  if (hitLines.length === 0) return;
  const textTop = Math.min(...hitLines.map((l) => l.y));
  const textBottom = Math.max(...hitLines.map((l) => l.y + l.height));
  const spare = Math.max(0, innerBottom - spanTop - (textBottom - textTop));
  const targetTop =
    col.vAlign === "center" ? spanTop + spare / 2 : innerBottom - (textBottom - textTop);
  const shiftY = targetTop - textTop;
  if (Math.abs(shiftY) < 0.25) return;
  for (const line of hitLines) {
    const moved = line.runs.filter(inCol);
    line.runs = line.runs.filter((run) => !inCol(run));
    extraLines.push({ ...line, y: line.y + shiftY, runs: moved });
  }
}

/**
 * Suppresses internal horizontal borders across `w:vMerge` header table spans and shifts
 * vertically aligned (`center`/`bottom`) cell runs across their full row or merged span (#3902).
 */
export function applyHeaderTableMerges(
  rows: HeaderTableRowRecord[],
  extraLines: LayoutLine[],
): void {
  if (rows.length === 0) return;
  const parsed = rows.map((r) => rowCells(r.spec));
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const cols = parsed[r];
    if (row && cols) suppressRowMergedBorders(row, cols, parsed[r - 1], parsed[r + 1]);
  }
  for (let r = 0; r < rows.length; r++) alignRowCells(rows, parsed, r, extraLines);
}
