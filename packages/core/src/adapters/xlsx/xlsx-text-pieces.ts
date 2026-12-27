import { paintAligned } from "./xlsx-alignment.js";
import type { XlsxCell, XlsxTextRun } from "./xlsx-types.js";

export type XlsxTextAlign = "left" | "center" | "right";
export interface XlsxTextBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A stretch of the source text drawn in one font. */
export interface XlsxTextSegment {
  start: number;
  end: number;
  size: number;
  bold: boolean;
  italic: boolean;
  font: string;
  run?: XlsxTextRun;
}

export interface XlsxTextPiece {
  text: string;
  /** Offset of the piece in the layout's `source`. */
  start: number;
  x: number;
  w: number;
  segment: XlsxTextSegment;
}

export interface XlsxTextLine {
  /** Vertical middle of the line. */
  y: number;
  pieces: XlsxTextPiece[];
}

/** Where every piece of a cell's text goes. Drawing and search highlights both read it (#2464). */
export interface XlsxTextLayout {
  source: string;
  lines: XlsxTextLine[];
  lineH: number;
  clip: XlsxTextBox;
  align: XlsxTextAlign;
  /** When set, line positions are relative to this point, turned by `angle` radians. */
  spin?: { x: number; y: number; angle: number };
}

export type XlsxTextMeasure = (text: string, segment: XlsxTextSegment) => number;

export function slicePieces(
  source: string,
  segments: readonly XlsxTextSegment[],
  range: { start: number; end: number },
  measure: XlsxTextMeasure,
): XlsxTextPiece[] {
  const pieces: XlsxTextPiece[] = [];
  let x = 0;
  for (const segment of segments) {
    const start = Math.max(range.start, segment.start);
    const end = Math.min(range.end, segment.end);
    if (start >= end) continue;
    const text = source.slice(start, end);
    const w = measure(text, segment);
    pieces.push({ text, start, x, w, segment });
    x += w;
  }
  return pieces;
}

/** Widens the gaps between words until the line fills the cell. */
function justifyPieces(
  pieces: readonly XlsxTextPiece[],
  availW: number,
  measure: XlsxTextMeasure,
): XlsxTextPiece[] {
  const words = pieces.flatMap((piece) =>
    [...piece.text.matchAll(/\S+|\s+/g)].map((m) => ({
      ...piece,
      text: m[0],
      start: piece.start + m.index,
      w: measure(m[0], piece.segment),
    })),
  );
  const gaps = words.filter((word) => !word.text.trim()).length;
  const used = words.reduce((sum, word) => sum + word.w, 0);
  const extra = gaps > 0 ? Math.max(0, availW - used) / gaps : 0;
  let x = 0;
  for (const word of words) {
    if (!word.text.trim()) word.w += extra;
    word.x = x;
    x += word.w;
  }
  return words;
}

function repeatOrDistribute(
  mode: "fill" | "distributed",
  pieces: readonly XlsxTextPiece[],
  availW: number,
  measure: XlsxTextMeasure,
): XlsxTextPiece[] {
  const out: XlsxTextPiece[] = [];
  const used = pieces.map(() => 0);
  // paintAligned selects a run's font before measuring it, so the font can carry the run's index.
  const ruler = {
    font: "0",
    measureText(text: string) {
      return { width: measure(text, pieces[Number(this.font)].segment) };
    },
  };
  paintAligned(
    ruler as unknown as CanvasRenderingContext2D,
    mode,
    pieces.map((piece, i) => ({ text: piece.text, font: String(i) })),
    0,
    availW,
    (text, x, i) => {
      const piece = pieces[i];
      const start = piece.start + (used[i] % piece.text.length);
      used[i] += text.length;
      out.push({ ...piece, text, start, x, w: measure(text, piece.segment) });
    },
  );
  return out;
}

/** Applies the alignments that spread one line across the cell. */
export function spreadPieces(
  cell: XlsxCell,
  pieces: XlsxTextPiece[],
  last: boolean,
  availW: number,
  measure: XlsxTextMeasure,
): XlsxTextPiece[] {
  const mode = cell.specialAlign;
  if (mode === "fill" || mode === "distributed")
    return repeatOrDistribute(mode, pieces, availW, measure);
  if (mode === "justify" && !last) return justifyPieces(pieces, availW, measure);
  return pieces;
}

export function piecesWidth(pieces: readonly XlsxTextPiece[]): number {
  const tail = pieces.at(-1);
  return tail ? tail.x + tail.w : 0;
}

/** Moves a line so its left edge, middle or right edge sits at `x`. */
export function anchorPieces(pieces: XlsxTextPiece[], align: XlsxTextAlign, x: number): void {
  const width = piecesWidth(pieces);
  const left = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
  for (const piece of pieces) piece.x += left;
}
