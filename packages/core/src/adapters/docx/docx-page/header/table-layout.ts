import type { DocxRunStyle } from "../../docx-types.js";
import { wrapCell } from "../header-cell-wrap.js";

export interface CellPiece {
  text: string;
  style: DocxRunStyle;
  /** `align:before:after` of the cell paragraph that starts here. */
  paragraph?: string;
  newLine?: boolean;
}

/** Where one cell's text goes in a line of its row. */
export interface CellPlace {
  x: number;
  width: number;
  align: string;
}

export interface RowLine<T> {
  groups: T[][];
  cells: CellPlace[];
  /** Paragraph spacing above and below this line. */
  gap: number;
  gapAfter: number;
}

interface CellLine<T> {
  pieces: T[];
  align: string;
  gap: number;
}

/** The pieces of each paragraph of a cell. */
function paragraphs<T extends CellPiece>(group: T[]): T[][] {
  const out: T[][] = [[]];
  for (const piece of group) {
    if (piece.newLine) out.push([]);
    else out.at(-1)?.push(piece);
  }
  return out;
}

function cellLines<T extends CellPiece>(group: T[], width: number) {
  const lines: CellLine<T>[] = [];
  let after = 0;
  for (const paragraph of paragraphs(group)) {
    const spec = paragraph.find((piece) => piece.paragraph)?.paragraph ?? "";
    const [align = "", before, below] = spec.split(":");
    const text = paragraph.filter((piece) => !piece.paragraph);
    for (const [i, pieces] of wrapCell(text, width).entries())
      lines.push({ pieces, align, gap: i ? 0 : after + (Number(before) || 0) });
    after = Number(below) || 0;
  }
  return { lines, after };
}

/** Columns and cell formatting of the row mark `widths|edges|cells`. */
export function rowCells(spec: string) {
  const [widths = "", , cells = ""] = spec.split("|");
  const formats = cells.split(",");
  let x = 0;
  return widths.split(",").map((value, i) => {
    const [shading = "", left, right, vAlign = ""] = (formats[i] ?? "").split(":");
    const width = Number(value) || 1;
    const cell = { x, width, shading, left: Number(left) || 0, right: Number(right) || 0, vAlign };
    x += width;
    return cell;
  });
}

/** Lays the cells of a row side by side: as many lines as the longest one needs. */
export function layoutRow<T extends CellPiece>(groups: T[][], spec: string): RowLine<T>[] {
  const columns = rowCells(spec);
  const laid = groups.map((group, i) => {
    const column = columns[i];
    const inner = column ? Math.max(1, column.width - column.left - column.right) : 1;
    return cellLines(group, inner);
  });
  const count = Math.max(1, ...laid.map((cell) => cell.lines.length));
  const shifted = laid.map((cell, i) => {
    const spare = count - cell.lines.length;
    const vAlign = columns[i]?.vAlign;
    const above = vAlign === "center" ? Math.floor(spare / 2) : vAlign === "bottom" ? spare : 0;
    return [...Array<undefined>(above), ...cell.lines];
  });
  const after = Math.max(0, ...laid.map((cell) => cell.after));
  return Array.from({ length: count }, (_, row) => ({
    groups: shifted.map((cell) => cell[row]?.pieces ?? []),
    cells: shifted.map((cell, i) => {
      const column = columns[i];
      return {
        x: column ? column.x + column.left : 0,
        width: column ? Math.max(1, column.width - column.left - column.right) : 1,
        align: cell[row]?.align ?? "",
      };
    }),
    gap: Math.max(0, ...shifted.map((cell) => cell[row]?.gap ?? 0)),
    gapAfter: row === count - 1 ? after : 0,
  }));
}

/** Puts each cell's pieces at its column, aligned by its paragraph. */
export function placeCells<T extends CellPiece & { width: number }>(
  groups: T[][],
  cells: CellPlace[],
) {
  return groups.flatMap((pieces, i) => {
    const cell = cells[i];
    if (!cell) return [];
    const free = Math.max(0, cell.width - pieces.reduce((sum, piece) => sum + piece.width, 0));
    const shift =
      cell.align === "center" ? free / 2 : /^(?:right|end)$/.test(cell.align) ? free : 0;
    let x = cell.x + shift;
    return pieces.map((piece, at) => {
      const placed = { ...piece, x, startsGroup: i > 0 && at === 0 };
      x += piece.width;
      return placed;
    });
  });
}
