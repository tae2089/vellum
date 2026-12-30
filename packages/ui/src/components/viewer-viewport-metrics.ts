export const VIEWPORT_PAGE_GAP_PX = 20;
export const VIEWPORT_PADDING_PX = 24;

export interface ViewportMetrics {
  paddingTop?: number;
  rowGap?: number;
}

/** Reads computed `paddingTop` and `rowGap` from a viewport element with safe defaults (#4077). */
export function readViewportMetrics(viewport?: HTMLElement | null): {
  paddingTop: number;
  rowGap: number;
} {
  if (!viewport || typeof getComputedStyle !== "function") {
    return { paddingTop: VIEWPORT_PADDING_PX, rowGap: VIEWPORT_PAGE_GAP_PX };
  }
  const style = getComputedStyle(viewport);
  const pad = Number.parseFloat(style.paddingTop);
  const gap = Number.parseFloat(style.rowGap || style.gap);
  return {
    paddingTop: Number.isFinite(pad) && pad >= 0 ? pad : VIEWPORT_PADDING_PX,
    rowGap: Number.isFinite(gap) && gap >= 0 ? gap : VIEWPORT_PAGE_GAP_PX,
  };
}
