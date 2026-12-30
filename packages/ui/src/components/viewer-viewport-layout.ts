import type { PageInfo, Rotation, ViewerState } from "@vellum-sdk/core";
import type { ViewMode } from "./viewer-toolbar.js";
import {
  VIEWPORT_PADDING_PX,
  VIEWPORT_PAGE_GAP_PX,
  type ViewportMetrics,
} from "./viewer-viewport-metrics.js";

const VIEWPORT_VIRTUALIZE_THRESHOLD = 60;
const VIEWPORT_WINDOW_RADIUS = 25;

function getPageHeightPxForZoom(page: PageInfo, zoom: number, rotation: Rotation): number {
  const swapped = rotation === 90 || rotation === 270;
  return Math.round((swapped ? page.width : page.height) * zoom);
}

function rowHeightAt(
  pages: PageInfo[],
  rowStart: number,
  zoom: number,
  rotation: Rotation,
  viewMode: ViewMode,
): number {
  const p1 = pages[rowStart];
  const h1 = p1 ? getPageHeightPxForZoom(p1, zoom, rotation) : 0;
  if (viewMode !== "facing") return h1;
  const p2 = pages[rowStart + 1];
  const h2 = p2 ? getPageHeightPxForZoom(p2, zoom, rotation) : 0;
  return Math.max(h1, h2);
}

const prefixSumCache = new WeakMap<PageInfo[], Map<string, Float64Array>>();

function getRowHeightPrefixSums(
  pages: PageInfo[],
  zoom: number,
  rotation: Rotation,
  viewMode: ViewMode,
  rowGap = VIEWPORT_PAGE_GAP_PX,
): Float64Array {
  let byKey = prefixSumCache.get(pages);
  if (!byKey) {
    byKey = new Map();
    prefixSumCache.set(pages, byKey);
  }
  const key = `${zoom}:${rotation}:${viewMode}:${pages.length}:${rowGap}`;
  const cached = byKey.get(key);
  if (cached) return cached;
  const step = viewMode === "facing" ? 2 : 1;
  const rowCount = Math.ceil(pages.length / step);
  const prefix = new Float64Array(rowCount + 1);
  for (let r = 0; r < rowCount; r++) {
    prefix[r + 1] = prefix[r] + rowHeightAt(pages, r * step, zoom, rotation, viewMode) + rowGap;
  }
  if (byKey.size >= 16) byKey.clear();
  byKey.set(key, prefix);
  return prefix;
}

/** Computes exact scrollTop for a 1-indexed page without scaling fixed padding or gaps (#503, #535). */
export function computePageScrollTop(
  pageNumber: number,
  pages: PageInfo[],
  zoom: number,
  rotation: Rotation,
  viewMode: ViewMode,
  metrics?: ViewportMetrics,
): number {
  if (pages.length === 0 || pageNumber <= 1 || viewMode === "single") return 0;
  const paddingTop = metrics?.paddingTop ?? VIEWPORT_PADDING_PX;
  const rowGap = metrics?.rowGap ?? VIEWPORT_PAGE_GAP_PX;
  const step = viewMode === "facing" ? 2 : 1;
  const targetRow = Math.floor(Math.min(pages.length - 1, Math.max(0, pageNumber - 1)) / step);
  return (
    paddingTop + (getRowHeightPrefixSums(pages, zoom, rotation, viewMode, rowGap)[targetRow] ?? 0)
  );
}

/** Scales only the offset inside the focal page row while keeping fixed gaps unscaled (#503). */
export function computeAnchoredZoomScrollTop(
  pages: PageInfo[],
  oldZoom: number,
  newZoom: number,
  rotation: Rotation,
  viewMode: ViewMode,
  prevScrollTop: number,
  viewportHeight: number,
  anchorY?: number,
  metrics?: ViewportMetrics,
): number {
  if (pages.length === 0 || viewMode === "single" || !(oldZoom > 0) || !(newZoom > 0)) {
    return prevScrollTop;
  }
  const paddingTop = metrics?.paddingTop ?? VIEWPORT_PADDING_PX;
  const rowGap = metrics?.rowGap ?? VIEWPORT_PAGE_GAP_PX;
  const ay = anchorY ?? viewportHeight / 2;
  const focalY = Math.max(0, prevScrollTop + ay);
  const step = viewMode === "facing" ? 2 : 1;
  let oldTop = paddingTop;
  let newTop = paddingTop;
  for (let i = 0; i < pages.length; i += step) {
    const oldH = rowHeightAt(pages, i, oldZoom, rotation, viewMode);
    const newH = rowHeightAt(pages, i, newZoom, rotation, viewMode);
    const oldEnd = oldTop + oldH;
    const isLast = i + step >= pages.length;
    if (focalY <= oldEnd + rowGap || isLast) {
      const clampedInRow = Math.min(oldH + rowGap, Math.max(0, focalY - oldTop));
      const newFocalY =
        clampedInRow <= oldH && oldH > 0
          ? newTop + clampedInRow * (newH / oldH)
          : newTop + newH + (clampedInRow - oldH);
      return Math.max(0, Math.round(newFocalY - ay));
    }
    oldTop += oldH + rowGap;
    newTop += newH + rowGap;
  }
  return Math.max(0, Math.round(newTop - ay));
}

function sumSpanHeightPx(
  pages: PageInfo[],
  state: ViewerState,
  fromIdx: number,
  toIdx: number,
  viewMode: ViewMode,
): number {
  if (fromIdx >= toIdx) return 0;
  const step = viewMode === "facing" ? 2 : 1;
  const prefix = getRowHeightPrefixSums(pages, state.zoom, state.rotation, viewMode);
  const startRow = Math.floor(fromIdx / step);
  const endRow = Math.min(prefix.length - 1, Math.ceil(toIdx / step));
  return Math.max(0, (prefix[endRow] ?? 0) - (prefix[startRow] ?? 0));
}

/**
 * Estimates the 1-indexed page number located at `scrollTop` from cumulative
 * page/row heights via O(log N) binary search (#288, #307, #392).
 */
export function estimatePageAtScrollTop(
  scrollTop: number,
  viewportHeight: number,
  pages: PageInfo[],
  state: ViewerState,
  viewMode: ViewMode,
  metrics?: ViewportMetrics,
): number | null {
  if (pages.length === 0) return null;
  const paddingTop = metrics?.paddingTop ?? VIEWPORT_PADDING_PX;
  const rowGap = metrics?.rowGap ?? VIEWPORT_PAGE_GAP_PX;
  const targetY = Math.max(0, scrollTop - paddingTop + Math.min(viewportHeight * 0.25, 160));
  const step = viewMode === "facing" ? 2 : 1;
  const prefix = getRowHeightPrefixSums(pages, state.zoom, state.rotation, viewMode, rowGap);
  const rowCount = prefix.length - 1;
  let lo = 0;
  let hi = rowCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (targetY < (prefix[mid + 1] ?? 0)) hi = mid;
    else lo = mid + 1;
  }
  return Math.min(pages.length, lo * step + 1);
}

interface ViewportWindow {
  startIdx: number;
  endIdx: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
}

export function computeViewportWindow(
  pages: PageInfo[],
  state: ViewerState,
  viewMode: ViewMode,
): ViewportWindow {
  const totalPages = pages.length;
  if (viewMode === "single") {
    const startIdx = Math.max(0, Math.min(totalPages - 1, state.currentPage - 1));
    return {
      startIdx,
      endIdx: Math.min(totalPages, startIdx + 1),
      topSpacerPx: 0,
      bottomSpacerPx: 0,
    };
  }
  if (totalPages <= VIEWPORT_VIRTUALIZE_THRESHOLD) {
    return { startIdx: 0, endIdx: totalPages, topSpacerPx: 0, bottomSpacerPx: 0 };
  }
  const center = Math.max(0, Math.min(totalPages - 1, state.currentPage - 1));
  let startIdx = Math.max(0, center - VIEWPORT_WINDOW_RADIUS);
  let endIdx = Math.min(totalPages, center + VIEWPORT_WINDOW_RADIUS + 1);
  if (viewMode === "facing") {
    startIdx = startIdx & ~1;
    if (endIdx < totalPages && endIdx % 2 === 1) endIdx += 1;
  }
  const topSpacerPx = sumSpanHeightPx(pages, state, 0, startIdx, viewMode);
  const bottomSpacerPx = sumSpanHeightPx(pages, state, endIdx, totalPages, viewMode);
  return { startIdx, endIdx, topSpacerPx, bottomSpacerPx };
}
