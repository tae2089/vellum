/**
 * Estimates a direct shrink factor in `[minScale, 1]` from measured text height
 * against the container box height to prevent substitute-font overflow.
 */
export function computeOverflowShrinkScale(
  contentHeight: number,
  boxHeight: number,
  minScale = 0.65,
): number {
  if (!Number.isFinite(contentHeight) || !Number.isFinite(boxHeight) || boxHeight <= 0) {
    return 1;
  }
  if (contentHeight <= boxHeight) return 1;
  const raw = Math.max(minScale, Math.min(1, boxHeight / contentHeight));
  return Math.round(raw * 1000) / 1000;
}

/**
 * Finds the largest text scale in `[minScale, 1]` whose wrapped height fits within
 * `boxHeight` using a bounded 6-step binary search.
 */
export function fitTextScaleToHeight(
  measureHeight: (scale: number) => number,
  boxHeight: number,
  minScale = 0.65,
): number {
  if (!Number.isFinite(boxHeight) || boxHeight <= 0) return 1;
  if (measureHeight(1) <= boxHeight) return 1;
  let lo = Math.max(0.1, Math.min(1, minScale));
  let hi = 1;
  if (measureHeight(lo) > boxHeight) return lo;
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2;
    if (measureHeight(mid) <= boxHeight) lo = mid;
    else hi = mid;
  }
  return Math.round(lo * 1000) / 1000;
}
