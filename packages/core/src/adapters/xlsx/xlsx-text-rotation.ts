import { graphemes } from "../../graphemes.js";
import type {
  XlsxTextAlign,
  XlsxTextBox,
  XlsxTextLayout,
  XlsxTextLine,
  XlsxTextPiece,
} from "./xlsx-text-pieces.js";
import { anchorPieces, piecesWidth } from "./xlsx-text-pieces.js";
import type { XlsxCell } from "./xlsx-types.js";

const EDGE = 2;

/** `textRotation` counts 1-90 upwards and 91-180 as 1-90 degrees downwards (ECMA-376 18.8.1). */
function canvasAngle(rotation: number): number {
  return ((rotation <= 90 ? -rotation : rotation - 90) * Math.PI) / 180;
}

/** Length available along a turned line before it leaves the cell. */
export function rotatedTextRoom(rect: XlsxTextBox, rotation: number): number {
  const angle = canvasAngle(rotation);
  const across = Math.abs(Math.cos(angle));
  const down = Math.abs(Math.sin(angle));
  if (down > 0.999) return rect.h;
  return Math.min(rect.w / across, rect.h / down);
}

/** Centre of a `size` long block aligned inside `from`..`from + room`. */
function blockCentre(
  from: number,
  room: number,
  size: number,
  side: "start" | "center" | "end",
  padding: number,
): number {
  if (side === "center") return from + room / 2;
  // Padding gives way before the text has to be cut.
  const pad = Math.max(EDGE, Math.min(padding, room - size - EDGE));
  return side === "start" ? from + pad + size / 2 : from + room - pad - size / 2;
}

function horizontalSide(align: XlsxTextAlign) {
  return align === "center" ? "center" : align === "right" ? "end" : "start";
}

function verticalSide(cell: XlsxCell) {
  return cell.vertAlign === "center" ? "center" : cell.vertAlign === "top" ? "start" : "end";
}

/** At a right angle the reading direction is vertical, so vertical alignment sets the line's side. */
function lineAlign(cell: XlsxCell, align: XlsxTextAlign, rotation: number): XlsxTextAlign {
  if (rotation !== 90 && rotation !== 180) return align;
  const side = verticalSide(cell);
  if (side === "center") return "center";
  return (side === "end") === (rotation === 90) ? "left" : "right";
}

/** Places turned lines as one block, aligned in the cell by its outer bounds (#2744). */
export function placeRotatedLines(
  cell: XlsxCell,
  rect: XlsxTextBox,
  align: XlsxTextAlign,
  lines: XlsxTextPiece[][],
  lineH: number,
): Pick<XlsxTextLayout, "lines" | "align" | "spin"> {
  const rotation = cell.textRotation ?? 0;
  const angle = canvasAngle(rotation);
  const across = Math.abs(Math.cos(angle));
  const down = Math.abs(Math.sin(angle));
  const length = Math.max(0, ...lines.map(piecesWidth));
  const depth = lines.length * lineH;
  const w = across * length + down * depth;
  const h = down * length + across * depth;
  const x = blockCentre(rect.x, rect.w, w, horizontalSide(align), 8 + (cell.indent ?? 0) * 8);
  const y = blockCentre(rect.y, rect.h, h, verticalSide(cell), EDGE);
  const inner = lineAlign(cell, align, rotation);
  const edge = inner === "center" ? 0 : inner === "right" ? length / 2 : -length / 2;
  for (const pieces of lines) anchorPieces(pieces, inner, edge);
  return {
    lines: lines.map((pieces, i) => ({ pieces, y: (i - (lines.length - 1) / 2) * lineH })),
    align: inner,
    spin: { x, y, angle },
  };
}

function stackColumns(source: string, perColumn: number): { start: number; end: number }[][] {
  const columns: { start: number; end: number }[][] = [[]];
  let start = 0;
  for (const text of graphemes(source)) {
    const end = start + text.length;
    if (/^\r?\n$/.test(text)) columns.push([]);
    else {
      if ((columns.at(-1)?.length ?? 0) >= perColumn) columns.push([]);
      columns.at(-1)?.push({ start, end });
    }
    start = end;
  }
  return columns;
}

/** Stacks upright characters top to bottom (`textRotation="255"`), one column per line. */
export function placeStackedText(
  cell: XlsxCell,
  rect: XlsxTextBox,
  align: XlsxTextAlign,
  source: string,
  size: number,
  wraps: boolean,
  slice: (range: { start: number; end: number }) => XlsxTextPiece[],
): XlsxTextLine[] {
  const step = Math.ceil(size * 1.15);
  const columnW = Math.ceil(size * 1.32);
  const perColumn = wraps
    ? Math.max(1, Math.floor((rect.h - EDGE * 2) / step))
    : Number.POSITIVE_INFINITY;
  const columns = stackColumns(source, perColumn);
  const padding = 8 + (cell.indent ?? 0) * 8;
  const block = columns.length * columnW;
  const x = blockCentre(rect.x, rect.w, block, horizontalSide(align), padding);
  const lines: XlsxTextLine[] = [];
  columns.forEach((column, c) => {
    const y = blockCentre(rect.y, rect.h, column.length * step, verticalSide(cell), EDGE);
    column.forEach((range, i) => {
      const pieces = slice(range);
      anchorPieces(pieces, "center", x + (c - (columns.length - 1) / 2) * columnW);
      lines.push({ y: y + (i - (column.length - 1) / 2) * step, pieces });
    });
  });
  return lines;
}
