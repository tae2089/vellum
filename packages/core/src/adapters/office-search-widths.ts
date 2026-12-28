import type { NormalizedRect, TextSpan } from "../types.js";

// HWP alignment clones spans but preserves their rects. Keep metrics local to
// layout/search without serializing them into the public text layer.
const positions = new WeakMap<NormalizedRect, () => number[]>();

export function registerSearchWidths(rect: NormalizedRect, build: () => number[]) {
  let cached: number[] | undefined;
  positions.set(rect, () => {
    cached ??= build();
    return cached;
  });
}

type RangeRects = (start: number, end: number, wholeSpan: boolean) => NormalizedRect[];
const areas = new WeakMap<NormalizedRect, RangeRects>();

/** For text that does not run as one line across its span, such as wrapped or turned text. */
export function registerSearchRects(rect: NormalizedRect, build: RangeRects) {
  areas.set(rect, build);
}

export function searchRects(span: TextSpan, start: number, end: number): NormalizedRect[] {
  return areas.get(span.rect)?.(start, end, start === 0 && end === span.text.length) ?? [];
}

export function searchOffsets(span: TextSpan, start: number, end: number) {
  const build = positions.get(span.rect);
  if (build) {
    const xs = build();
    const left = xs[start];
    const right = xs[end];
    if (Number.isFinite(left) && Number.isFinite(right) && right > left)
      return [left, right] as const;
  }
  const len = Math.max(1, span.text.length);
  return [start / len, end / len] as const;
}

// Build only for a partial match. Scale each run to its actual layout advance,
// preserving UTF-16 indices even when a glyph is represented by two code units.
export function runOffsets(text: string, measure: (glyph: string) => number): number[] {
  const xs = [0];
  let width = 0;
  const widths = new Map<string, number>();
  for (const glyph of text) {
    if (glyph.length === 2) xs.push(width);
    const advance = widths.get(glyph) ?? measure(glyph);
    widths.set(glyph, advance);
    width += advance;
    xs.push(width);
  }
  return width > 0 ? xs.map((x) => x / width) : [];
}

export function registerHwpWidths(span: TextSpan, xs?: number[]) {
  if (!Array.isArray(xs) || xs[0] !== 0) return;
  const width = xs.at(-1);
  if (!width || width <= 0 || !xs.every(Number.isFinite)) return;
  registerSearchWidths(span.rect, () => {
    if (xs.length === span.text.length + 1) return xs.map((x) => x / width);
    const result = [0];
    let i = 0;
    for (const glyph of span.text) {
      if (glyph.length === 2) result.push(xs[i] / width);
      result.push(xs[++i] / width);
    }
    return xs.length === i + 1 ? result : [];
  });
}
