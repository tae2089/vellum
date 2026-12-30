import type { NormalizedRect, TextSpan } from "@vellum-sdk/core";

export interface SelectionPart {
  pageIndex: number;
  span: TextSpan;
  text: string;
}

type Cell = { sheetIndex: number | string; row: number; column: number };

function cellOf({ span, pageIndex }: SelectionPart): Cell | undefined {
  const table = span.tableCell;
  const cell = table
    ? { sheetIndex: `${pageIndex}:${table.tableIndex}`, row: table.row, column: table.column }
    : span.cell;
  if (!cell) return;
  const { row, column } = cell;
  if (!Number.isInteger(row) || row < 0 || row >= 1_048_576) return;
  if (!Number.isInteger(column) || column < 0 || column >= 16_384) return;
  return cell;
}

function sameLine(a: NormalizedRect, b: NormalizedRect): boolean {
  const shorter = Math.min(a.height, b.height);
  if (shorter <= 0) return a.top === b.top;
  const bottom = Math.min(a.top + a.height, b.top + b.height);
  return bottom - Math.max(a.top, b.top) >= shorter / 2;
}

function tsvField(text: string): string {
  return /["\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function leftmostColumns(parts: readonly SelectionPart[]): Map<Cell["sheetIndex"], number> {
  const firstColumns = new Map<Cell["sheetIndex"], number>();
  for (const part of parts) {
    const cell = cellOf(part);
    if (!part.text || !cell) continue;
    const first = firstColumns.get(cell.sheetIndex) ?? cell.column;
    firstColumns.set(cell.sheetIndex, Math.min(first, cell.column));
  }

  return firstColumns;
}

function textSeparator(previous: SelectionPart | undefined, part: SelectionPart): string {
  if (!previous) return "";
  if (cellOf(previous)) return "\n";
  if (previous.pageIndex === part.pageIndex && sameLine(previous.span.rect, part.span.rect))
    return "";
  return /[\r\n]$/.test(previous.text) || /^[\r\n]/.test(part.text) ? "" : "\n";
}

// Bound padding from sparse coordinates, never the selected text or required separators.
function cellSeparators(parts: readonly SelectionPart[]) {
  const firstColumns = leftmostColumns(parts);
  let remaining = Math.min(65_536, parts.length * 256);
  function pad(separator: string, count: number): string {
    if (count <= 0 || count > remaining) return "";
    remaining -= count;
    return separator.repeat(count);
  }
  return (cell: Cell, previous: SelectionPart | undefined): string => {
    const last = previous && cellOf(previous);
    const prior = last?.sheetIndex === cell.sheetIndex ? last : undefined;
    if (prior?.row === cell.row) return `\t${pad("\t", cell.column - prior.column - 1)}`;
    const rows = prior ? pad("\n", cell.row - prior.row - 1) : "";
    const columns = pad("\t", cell.column - (firstColumns.get(cell.sheetIndex) ?? cell.column));
    return `${previous ? "\n" : ""}${rows}${columns}`;
  };
}

/** Join selected substrings in document order, using the original unrotated rectangles. */
export function formatSelection(parts: readonly SelectionPart[]): string {
  const cellSeparator = cellSeparators(parts);
  const output: string[] = [];
  let previous: SelectionPart | undefined;
  let field = "";
  for (const part of parts) {
    if (!part.text) continue;
    const cell = cellOf(part);
    const prior = previous?.pageIndex === part.pageIndex ? cellOf(previous) : undefined;
    if (
      cell &&
      prior?.sheetIndex === cell.sheetIndex &&
      prior.row === cell.row &&
      cell.column === prior.column
    ) {
      field += part.text;
      continue;
    }
    if (field) {
      output.push(tsvField(field));
      field = "";
    }
    if (cell) {
      output.push(cellSeparator(cell, previous));
      field = part.text;
    } else {
      output.push(textSeparator(previous, part), part.text);
    }
    previous = part;
  }
  if (field) output.push(tsvField(field));
  return output.join("");
}
