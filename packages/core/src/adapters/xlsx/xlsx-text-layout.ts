import { resolveCellTextX } from "./xlsx-alignment.js";
import { fillPieces } from "./xlsx-cell/fill-char.js";
import { fontStackFor, type XlsxNamedCell, type XlsxNamedRun } from "./xlsx-cell/font-stack.js";
import { fitGeneralNumber, type XlsxDisplayCell } from "./xlsx-cell/general-fit.js";
import { mirrorPieces } from "./xlsx-cell/reading-order.js";
import type { XlsxRowFitCell } from "./xlsx-cell/row-fit.js";
import { measureForRows } from "./xlsx-cell/row-measure.js";
import { scriptRunSize } from "./xlsx-cell/script-run.js";
import { spreadLineYs, spreadVertAlign } from "./xlsx-cell/vert-spread.js";
import { computeVertStartY } from "./xlsx-cell-style-draw.js";
import {
  anchorPieces,
  slicePieces,
  spreadPieces,
  type XlsxTextAlign,
  type XlsxTextBox,
  type XlsxTextLayout,
  type XlsxTextMeasure,
  type XlsxTextSegment,
} from "./xlsx-text-pieces.js";
import {
  placeStackedText,
  placeTurnedText,
  rotatedTextRoom,
  spreadAlong,
} from "./xlsx-text-rotation.js";
import { wrapXlsxTextRanges, type XlsxLineRange, xlsxWrapWidth } from "./xlsx-text-wrap.js";
import type { XlsxCell } from "./xlsx-types.js";

export function isXlsxTextCell(cell: XlsxCell): boolean {
  return !["n", "d", "b", "e"].includes(cell.rawType);
}

/** Justified and distributed text always wraps, whatever `wrapText` says (#2562, #2940). */
export function wrapsXlsxText(cell: XlsxCell): boolean {
  const spreads = cell.specialAlign === "justify" || cell.specialAlign === "distributed";
  return Boolean(cell.wrapText) || (spreads && isXlsxTextCell(cell));
}

export function resolveCellTextAlign(cell: XlsxCell): XlsxTextAlign {
  if (cell.align) return cell.align;
  if (cell.rawType === "n" || cell.rawType === "d") return "right";
  if (cell.rawType === "b" || cell.rawType === "e") return "center";
  return "left";
}

function resizeSegment(
  segment: Omit<XlsxTextSegment, "font">,
  size: number,
  fontStack: string,
): XlsxTextSegment {
  const { bold, italic } = segment;
  const font = `${italic ? "italic " : ""}${bold ? "700" : "400"} ${size}px ${fontStack}`;
  return { ...segment, size, font };
}

function buildSegments(cell: XlsxNamedCell, source: string, fontStack: string): XlsxTextSegment[] {
  const size = cell.fontSize ?? 12;
  const bold = Boolean(cell.bold);
  const italic = Boolean(cell.italic);
  if (!cell.runs?.length) {
    const scaled = cell.fontVertAlign ? Math.max(7, Math.round(size * 0.7 * 10) / 10) : size;
    const whole = { start: 0, end: source.length, size, bold, italic };
    return [resizeSegment(whole, scaled, fontStackFor(cell.fontName, fontStack))];
  }
  let start = 0;
  return cell.runs.map((run) => {
    const end = start + run.text.length;
    const look = { bold: run.bold ?? bold, italic: run.italic ?? italic };
    const segment = { start, end, size, ...look, run };
    start = end;
    const stack = fontStackFor((run as XlsxNamedRun).fontName ?? cell.fontName, fontStack);
    return resizeSegment(segment, scriptRunSize(run, run.fontSize ?? size), stack);
  });
}

function baselineShift(cell: XlsxCell): number {
  const size = cell.fontSize ?? 12;
  if (cell.fontVertAlign === "superscript") return -size * 0.32;
  return cell.fontVertAlign === "subscript" ? size * 0.24 : 0;
}

function shrinkSegments(
  segments: XlsxTextSegment[],
  source: string,
  availW: number,
  measure: XlsxTextMeasure,
): XlsxTextSegment[] {
  const width = segments.reduce((sum, s) => sum + measure(source.slice(s.start, s.end), s), 0);
  if (availW <= 8 || width <= availW) return segments;
  return segments.map((s) => {
    // No minimum: Excel shrinks as far as it takes to show the whole text (#2939).
    const size = Math.max(0.1, Math.floor(s.size * (availW / width) * 10) / 10);
    return { ...s, size, font: s.font.replace(`${s.size}px`, `${size}px`) };
  });
}

/** Excel shortens a General number, and fills any other that does not fit with `#`. */
function numberOrHashes(
  cell: XlsxDisplayCell,
  room: number,
  measure: XlsxTextMeasure,
  fontStack: string,
): string {
  if (isXlsxTextCell(cell) || cell.rawType === "b" || cell.rawType === "e") return cell.value;
  const [whole] = buildSegments({ ...cell, fontVertAlign: undefined }, cell.value, fontStack);
  const availW = Math.max(0, room - 8);
  const fits = (text: string) => measure(text, whole) <= availW;
  if (fits(cell.value)) return cell.value;
  if (cell.generalFormat && cell.rawNumericValue !== undefined) {
    const shorter = fitGeneralNumber(cell.rawNumericValue, fits);
    if (shorter !== undefined) return shorter;
  }
  return "#".repeat(Math.max(1, Math.floor(availW / Math.max(1, measure("#", whole)))));
}

/** Justified and distributed lines are spread inside both paddings, so they wrap there too. */
function wrapWidth(cell: XlsxCell, room: number): number {
  const spreads = cell.specialAlign === "justify" || cell.specialAlign === "distributed";
  return spreads ? Math.max(12, room - 16) : xlsxWrapWidth(room);
}

/** Wraps text whose fonts may change along the way, by the widths it will be drawn with. */
function wrapSegments(
  source: string,
  segments: readonly XlsxTextSegment[],
  availW: number,
  measure: XlsxTextMeasure,
): XlsxLineRange[] {
  let at = 0;
  const widths = new Map<string, number>();
  return wrapXlsxTextRanges(source, availW, (ch, index) => {
    while (at > 0 && index < segments[at].start) at--;
    while (at < segments.length - 1 && index >= segments[at].end) at++;
    const key = `${at} ${ch}`;
    const width = widths.get(key) ?? measure(ch, segments[at]);
    widths.set(key, width);
    return width;
  });
}

/** Lines the row must make room for, wrapped exactly as they will be drawn. */
export function measureXlsxTextRows(
  cell: XlsxRowFitCell,
  colW: number,
  /** The CSS font stack the cells are drawn with, the viewer's font first (#3481). */
  fontStack = "sans-serif",
): { count: number; size: number } {
  if (cell.noRowFit) return { count: 0, size: 0 };
  const size = cell.fontSize ?? 12;
  const wraps = wrapsXlsxText(cell);
  // Without wrapping, Excel keeps even text with line breaks on one line (#2616).
  if (!wraps) return { count: 1, size };
  const segments = buildSegments({ ...cell, fontVertAlign: undefined }, cell.value, fontStack);
  const availW = wrapWidth(cell, colW - (cell.indent ?? 0) * 8);
  const count = wrapSegments(cell.value, segments, availW, measureForRows).length;
  return { count, size: segments.reduce((m, s) => Math.max(m, s.size), size) };
}

/**
 * Lays out a cell's text inside `rect`: wrapping, alignment, indent, shrinking and rotation, for
 * plain and rich text alike. `extent` is the horizontal room, neighbours included (#2744, #2825).
 */
export function layoutXlsxCellText(
  cell: XlsxDisplayCell,
  rect: XlsxTextBox,
  extent: { x: number; w: number },
  measure: XlsxTextMeasure,
  fontStack: string,
): XlsxTextLayout {
  const rotation = cell.textRotation ?? 0;
  const stacked = rotation === 255;
  const turned = rotation > 0 && !stacked;
  const indent = (cell.indent ?? 0) * 8;
  const align = resolveCellTextAlign(cell);
  const wraps = wrapsXlsxText(cell);
  const room = turned ? rotatedTextRoom(rect, rotation) : rect.w;
  const source = cell.runs?.length
    ? cell.runs.map((run) => run.text).join("")
    : wraps || cell.shrinkToFit || stacked
      ? cell.value
      : numberOrHashes(cell, room, measure, fontStack);

  let segments = buildSegments(cell, source, fontStack);
  if (cell.shrinkToFit && !wraps && !stacked)
    segments = shrinkSegments(segments, source, Math.max(8, room - 10 - indent), measure);
  const maxSize = segments.reduce((m, s) => Math.max(m, s.size), 0) || (cell.fontSize ?? 12);
  const lineH = Math.ceil(maxSize * 1.32);
  const clip = {
    x: extent.x + 1,
    y: rect.y + 1,
    w: Math.max(1, extent.w - 2),
    h: Math.max(1, rect.h - 2),
  };
  const base = { source, lineH, clip };
  const slice = (range: { start: number; end: number }) =>
    slicePieces(source, segments, range, measure);

  if (stacked) {
    const lines = placeStackedText(cell, rect, align, source, maxSize, wraps, slice);
    return { ...base, lines, align: "center" };
  }
  const ranges = wraps
    ? wrapSegments(source, segments, wrapWidth(cell, room - indent), measure)
    : [{ start: 0, end: source.length, last: true }];
  if (turned) {
    const rows = () =>
      ranges.map((range) => spreadAlong(cell, slice(range), range.last, room - indent, measure));
    const args = [cell, rect, align, source, segments, rows, ranges.length, lineH] as const;
    return { ...base, ...placeTurnedText(...args, measure) };
  }

  const shift = cell.runs?.length ? 0 : baselineShift(cell);
  const startY = computeVertStartY(rect, ranges.length, lineH, spreadVertAlign(cell)) + shift;
  const spread = spreadLineYs(cell, rect, ranges.length, lineH);
  const x = resolveCellTextX(rect, align, indent);
  const padded = { left: rect.x + 8 + indent, right: rect.x + rect.w - 8 };
  const filled = fillPieces(cell.fillText, ranges.length, source, segments, padded, measure);
  if (filled) return { ...base, lines: [{ y: startY, pieces: filled }], align: "left" };
  const lines = ranges.map((range, i) => {
    const pieces = spreadPieces(cell, slice(range), range.last, rect.w - 16 - indent, measure);
    anchorPieces(pieces, align, x);
    mirrorPieces(cell, pieces);
    return { y: spread?.[i] ?? startY + i * lineH, pieces };
  });
  return { ...base, lines, align };
}
