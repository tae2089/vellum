/** Converts normalized `strokeWidth` (ratio of page width when `0 < w < 1`) into PDF points. */
export function resolveStrokeWidthPt(strokeWidth: number, pageWidth: number): number {
  if (strokeWidth > 0 && strokeWidth < 1) {
    return Math.max(0.5, strokeWidth * Math.max(1, pageWidth));
  }
  return Math.max(0.5, strokeWidth);
}
