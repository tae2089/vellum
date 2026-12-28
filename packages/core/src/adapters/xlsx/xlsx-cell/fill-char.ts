import type { XlsxTextPiece } from "../xlsx-text-pieces.js";
import { slicePieces, type XlsxTextMeasure, type XlsxTextSegment } from "../xlsx-text-pieces.js";

/** Where a number format's `*x` sits in the displayed text, and the character to repeat (#2505). */
export interface XlsxFill {
  at: number;
  ch: string;
}

const MARK = "\uE000";

/** Stands a marker in for the first `*x` of a format section, as literal text every reader keeps. */
export function markFill(section: string): string {
  // Quoted text, escapes, brackets and `_x` are skipped whole, so their `*` is not the fill.
  const token = /"[^"]*"?|\\.|\[[^\]]*\]?|_.|\*(.)/g;
  for (const match of section.matchAll(token)) {
    const ch = match[1];
    if (ch === undefined) continue;
    const rest = section.slice(match.index + match[0].length);
    return `${section.slice(0, match.index)}"${MARK}"\\${ch}${rest}`;
  }
  return section;
}

/** Takes the marker back out of the formatted text. */
export function takeFill(text: string): { text: string; fill?: XlsxFill } {
  const at = text.indexOf(MARK);
  const ch = text[at + 1];
  if (at < 0 || ch === undefined) return { text: text.replace(MARK, "") };
  return { text: text.slice(0, at) + text.slice(at + 2), fill: { at, ch } };
}

/**
 * The pieces of a filled cell: the text before the fill at the left padding, the text after it
 * against the right one, and the fill character between. `undefined` when there is no room.
 */
export function fillPieces(
  fill: XlsxFill | undefined,
  lines: number,
  source: string,
  segments: readonly XlsxTextSegment[],
  { left, right }: { left: number; right: number },
  measure: XlsxTextMeasure,
): XlsxTextPiece[] | undefined {
  if (!fill || lines !== 1) return undefined;
  const before = slicePieces(source, segments, { start: 0, end: fill.at }, measure);
  const after = slicePieces(source, segments, { start: fill.at, end: source.length }, measure);
  const widthOf = (pieces: XlsxTextPiece[]) => pieces.reduce((sum, p) => sum + p.w, 0);
  const segment = segments[0];
  const chW = segment ? measure(fill.ch, segment) : 0;
  const room = right - left - widthOf(before) - widthOf(after);
  if (!segment || chW <= 0 || room < 0) return undefined;
  const text = fill.ch.repeat(Math.min(1024, Math.floor(room / chW)));
  for (const piece of before) piece.x += left;
  for (const piece of after) piece.x += right - widthOf(after);
  const w = text ? measure(text, segment) : 0;
  const filler = { text, start: fill.at, x: left + widthOf(before), w, segment };
  return [...before, ...(text ? [filler] : []), ...after];
}
