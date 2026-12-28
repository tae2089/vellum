import type { TextSpan } from "../../../types.js";
import type { XlsxTextLayout, XlsxTextMeasure, XlsxTextPiece } from "../xlsx-text-pieces.js";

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
  if (left === x && right === x + w) return { text, start: 0 };
  const measured = measure(text, segment);
  const k = measured > 0 ? w / measured : 1;
  const widthOf = (n: number) => measure(text.slice(0, n), segment) * k;
  const first = prefixAt(widthOf, text.length, left - x);
  let start = Math.max(0, first - Number(widthOf(first) > left - x));
  let end = prefixAt(widthOf, text.length, right - x);
  if (start > 0 && isLowSurrogate(text, start)) start--;
  if (isLowSurrogate(text, end)) end++;
  return { text: text.slice(start, end), start };
}

/** Place native selection boxes at painted glyphs while keeping the searchable source intact. */
export function buildXlsxSelectionSpans(
  span: TextSpan,
  text: XlsxTextLayout,
  page: { width: number; height: number },
  measure: XlsxTextMeasure,
): TextSpan[] {
  if (text.spin) return [span];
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
