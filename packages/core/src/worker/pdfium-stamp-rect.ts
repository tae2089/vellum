/** `/Rect` of a tilted text stamp: its box's bounds, with the box itself kept beside it (#3754). */
export const STAMP_TILT = (6 * Math.PI) / 180;

export const STAMP_RECT_KEY = "VellumRect";

/** A PDF rectangle as `[left, bottom, right, top]`. */
export type PdfRectNumbers = [number, number, number, number];

/** The box tilted about its middle, as the smallest upright rectangle that holds it. */
export function tiltedBounds([left, bottom, right, top]: PdfRectNumbers): PdfRectNumbers {
  const [width, height] = [right - left, top - bottom];
  const [cos, sin] = [Math.cos(STAMP_TILT), Math.sin(STAMP_TILT)];
  const [wide, tall] = [width * cos + height * sin, width * sin + height * cos];
  const [cx, cy] = [(left + right) / 2, (bottom + top) / 2];
  return [cx - wide / 2, cy - tall / 2, cx + wide / 2, cy + tall / 2];
}

/**
 * The box a `/VellumRect` value names, when it still belongs to the annotation's `/Rect`: another
 * program that moved the annotation leaves the value behind.
 */
export function keptStampRect(value: string, rect: PdfRectNumbers): PdfRectNumbers | null {
  const numbers = value.split(" ").map(Number);
  if (numbers.length !== 4 || !numbers.every(Number.isFinite)) return null;
  const kept = numbers as PdfRectNumbers;
  const off = (i: number) =>
    Math.abs((kept[i] ?? 0) + (kept[i + 2] ?? 0) - (rect[i] ?? 0) - (rect[i + 2] ?? 0)) / 2;
  return off(0) < 1 && off(1) < 1 ? kept : null;
}
