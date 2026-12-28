import type { TextSpan } from "../../../types.js";
import { scriptRunShift } from "../xlsx-cell/script-run.js";
import type { XlsxTextLayout, XlsxTextMeasure, XlsxTextPiece } from "../xlsx-text-pieces.js";
import { clipTurnedTextBox, selectionClipPath } from "./turned-text-clip.js";

function prefixAt(widthOf: (count: number) => number, length: number, target: number) {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (widthOf(mid) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function isLowSurrogate(text: string, i: number) {
  const char = text.charCodeAt(i);
  return char >= 0xdc00 && char <= 0xdfff;
}

/** Retain the characters touching the visible portion, not the invisible tail of the cell. */
function clippedSource(
  piece: XlsxTextPiece,
  left: number,
  right: number,
  measure: XlsxTextMeasure,
) {
  const { text, x, w, segment } = piece;
  if (left === x && right === x + w) return { text, start: 0, from: x, to: x + w };
  const measured = measure(text, segment);
  const k = measured > 0 ? w / measured : 1;
  const widthOf = (n: number) => measure(text.slice(0, n), segment) * k;
  const first = prefixAt(widthOf, text.length, left - x);
  let start = Math.max(0, first - Number(widthOf(first) > left - x));
  let end = prefixAt(widthOf, text.length, right - x);
  if (start > 0 && isLowSurrogate(text, start)) start--;
  if (isLowSurrogate(text, end)) end++;
  return { text: text.slice(start, end), start, from: x + widthOf(start), to: x + widthOf(end) };
}

function visibleTurnedPiece(
  piece: XlsxTextPiece,
  y: number,
  layout: XlsxTextLayout,
  spin: NonNullable<XlsxTextLayout["spin"]>,
  measure: XlsxTextMeasure,
) {
  const h = layout.lineH;
  const hit = clipTurnedTextBox({ x: piece.x, y, w: piece.w, h }, spin, layout.clip);
  if (!hit) return undefined;
  const { x, w } = hit.localBox;
  const clipped = clippedSource(piece, x, x + w, measure);
  const advance = clipped.to - clipped.from;
  if (!clipped.text || advance <= 0) return undefined;
  const selectionClip =
    hit.polygon && selectionClipPath(hit.polygon, { x: clipped.from, y, w: advance, h });
  return { ...clipped, advance, selectionClip };
}

function turnedSelectionSpans(
  span: TextSpan,
  layout: XlsxTextLayout,
  spin: NonNullable<XlsxTextLayout["spin"]>,
  page: { width: number; height: number },
  measure: XlsxTextMeasure,
): TextSpan[] {
  const cos = Math.cos(spin.angle);
  const sin = Math.sin(spin.angle);
  const angle = (Math.round((spin.angle * 180) / Math.PI) + 360) % 360;
  const sideways = angle === 90 || angle === 270;
  const out: (TextSpan & { angle: number; selectionClip?: string })[] = [];
  for (const line of layout.lines) {
    for (const piece of line.pieces) {
      const y0 = line.y + scriptRunShift(piece.segment);
      const y = y0 - layout.lineH / 2;
      const clipped = visibleTurnedPiece(piece, y, layout, spin, measure);
      if (!clipped) continue;
      const charStart = Math.min(span.charEnd, span.charStart + piece.start + clipped.start);
      // Preserve each partly visible glyph's advance and clip its paint, rather than squeezing it.
      const middle = (clipped.from + clipped.to) / 2;
      const { advance, selectionClip } = clipped;
      // These extents are along the turned text itself, not its diagonal bounding box.
      // The text layer reads them in swapped order for quarter-turns.
      const w = sideways ? layout.lineH : advance;
      const h = sideways ? advance : layout.lineH;
      const rect = {
        left: (spin.x + middle * cos - y0 * sin - w / 2) / page.width,
        top: (spin.y + middle * sin + y0 * cos - h / 2) / page.height,
        width: w / page.width,
        height: h / page.height,
      };
      out.push({
        ...span,
        angle,
        rect,
        text: clipped.text,
        charStart,
        charEnd: Math.min(span.charEnd, charStart + clipped.text.length),
        fontSize: piece.segment.size,
        ...(selectionClip ? { selectionClip } : {}),
      });
    }
  }
  return out;
}

/** Place native selection boxes at painted glyphs while keeping the searchable source intact. */
export function buildXlsxSelectionSpans(
  span: TextSpan,
  text: XlsxTextLayout,
  page: { width: number; height: number },
  measure: XlsxTextMeasure,
): TextSpan[] {
  if (text.spin) return turnedSelectionSpans(span, text, text.spin, page, measure);
  const { clip, lineH } = text;
  const out: TextSpan[] = [];
  for (const line of text.lines) {
    const top = Math.max(clip.y, line.y - lineH / 2);
    const bottom = Math.min(clip.y + clip.h, line.y + lineH / 2);
    if (bottom <= top) continue;
    for (const piece of line.pieces) {
      const left = Math.max(clip.x, piece.x);
      const right = Math.min(clip.x + clip.w, piece.x + piece.w);
      if (right <= left) continue;
      const clipped = clippedSource(piece, left, right, measure);
      if (!clipped.text) continue;
      const start = Math.min(span.charEnd, span.charStart + piece.start + clipped.start);
      out.push({
        ...span,
        text: clipped.text,
        charStart: start,
        charEnd: Math.min(span.charEnd, start + clipped.text.length),
        fontSize: piece.segment.size,
        rect: {
          left: left / page.width,
          top: top / page.height,
          width: (right - left) / page.width,
          height: (bottom - top) / page.height,
        },
      });
    }
  }
  return out;
}
