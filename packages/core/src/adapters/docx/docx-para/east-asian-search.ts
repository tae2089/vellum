import { graphemes } from "../../../graphemes.js";
import type { NormalizedRect, TextSpan } from "../../../types.js";
import type { LayoutLine } from "../docx-layout-types.js";
import { estimateTextWidth, getEffectiveFontSize } from "../docx-metrics.js";
import type { DocxRunStyle } from "../docx-types.js";
import type { PositionedRun } from "../docx-wrap.js";
import { combinedRowOffsets, combinedRows, verticalBoxScale } from "./east-asian-layout.js";
import { largestLineFont, runBaselineShift } from "./line-vertical.js";

type PageSize = { width: number; height: number };
const ASCENT = 0.85;
const GLYPH_HEIGHT = 1.05;

export function eastAsianRunRect(
  page: PageSize,
  line: LayoutLine,
  run: PositionedRun,
  textOffset: number,
): NormalizedRect {
  const font = getEffectiveFontSize(run.style);
  const vertical = run.style.eastAsianLayout?.vert;
  const baseline =
    (line.baseline ?? textOffset + largestLineFont(line) * ASCENT) +
    runBaselineShift(run.style) +
    (run.baselineShift ?? 0);
  const top = vertical ? -ASCENT : combinedRowOffsets[0] - ASCENT / 2;
  const count = vertical ? Math.max(1, [...graphemes(run.text)].length) : 0;
  const height = vertical
    ? (count - 1 + GLYPH_HEIGHT) * verticalBoxScale(count, run.style)
    : combinedRowOffsets[1] - combinedRowOffsets[0] + GLYPH_HEIGHT / 2;
  return {
    left: (line.x + run.x) / page.width,
    top: (line.y + baseline + top * font) / page.height,
    width: Math.max(0.002, run.width / page.width),
    height: Math.max(1, height * font) / page.height,
  };
}

/** Map UTF-16 search offsets to actual rows within an East Asian run's text box. */
export function eastAsianRunSearchRects(
  span: TextSpan,
  style: DocxRunStyle,
  page: PageSize,
  start: number,
  end: number,
): NormalizedRect[] {
  const font = getEffectiveFontSize(style);
  if (style.eastAsianLayout?.vert) {
    const scale = style.eastAsianLayout.vertCompress
      ? verticalBoxScale([...graphemes(span.text)].length, style)
      : 1;
    const step = (font * scale) / page.height;
    const results: NormalizedRect[] = [];
    let offset = 0;
    let row = 0;
    for (const unit of graphemes(span.text)) {
      const next = offset + unit.length;
      if (next > start && offset < end) {
        results.push({
          ...span.rect,
          top: span.rect.top + row * step,
          height: GLYPH_HEIGHT * step,
        });
      }
      offset = next;
      row++;
      if (offset >= end) break;
    }
    return results;
  }
  if (!style.eastAsianLayout?.combine) return [];
  const rows = combinedRows(span.text);
  const half = { ...style, eastAsianLayout: undefined, fontSize: style.fontSize / 2 };
  return rows.flatMap((text, row) => {
    const offset = row === 0 ? 0 : rows[0].length;
    const lo = Math.max(0, start - offset);
    const hi = Math.min(text.length, end - offset);
    if (lo >= hi) return [];
    const { before, width } = combinedRangeWidth(text, half, lo, hi);
    const rowWidth = estimateTextWidth(text, half);
    return [
      {
        left: span.rect.left + span.rect.width / 2 + (before - rowWidth / 2) / page.width,
        top:
          span.rect.top +
          (row * (combinedRowOffsets[1] - combinedRowOffsets[0]) * font) / page.height,
        width: Math.max(0.002, width / page.width),
        height: (GLYPH_HEIGHT * font) / (2 * page.height),
      },
    ];
  });
}

function combinedRangeWidth(text: string, style: DocxRunStyle, lo: number, hi: number) {
  let from = 0;
  let before = "";
  let match = "";
  for (const unit of graphemes(text)) {
    const to = from + unit.length;
    if (to <= lo) before += unit;
    else if (from < hi) match += unit;
    else break;
    from = to;
  }
  return { before: estimateTextWidth(before, style), width: estimateTextWidth(match, style) };
}
