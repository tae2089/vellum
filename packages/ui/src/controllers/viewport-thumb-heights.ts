import type { PageInfo, Rotation } from "@vellum-sdk/core";

export function thumbnailScale(page: PageInfo, rotation: Rotation): number {
  // Apply the sidebar's 160px width cap to both dimensions before rendering.
  const viewWidth = rotation === 90 || rotation === 270 ? page.height : page.width;
  return Math.min(140 / page.width, 160 / viewWidth, 0.35);
}

export function thumbnailCanvasSize(page: PageInfo, rotation: Rotation = 0) {
  const scale = thumbnailScale(page, rotation);
  const swapped = rotation === 90 || rotation === 270;
  return {
    width: Math.max(1, Math.round((swapped ? page.height : page.width) * scale)),
    height: Math.max(1, Math.round((swapped ? page.width : page.height) * scale)),
  };
}

export interface ThumbnailListMetrics {
  chrome: number;
  gap: number;
  paddingTop: number;
}

/** Measures the rendered row's non-canvas height so spacer geometry matches the current theme. */
export function readThumbListMetrics(list: HTMLElement): ThumbnailListMetrics {
  const { paddingTop, rowGap } = getComputedStyle(list);
  const row = list.querySelector(".thumb-item");
  const canvas = row?.querySelector(".thumb-canvas");
  const chrome =
    row && canvas
      ? Math.max(0, row.getBoundingClientRect().height - canvas.getBoundingClientRect().height)
      : 0;
  const gap = Number.parseFloat(rowGap) || 0;
  for (const [property, value] of [
    ["--vellum-thumb-row-chrome", chrome],
    ["--vellum-thumb-row-gap", gap],
  ] as const) {
    const pixels = `${value}px`;
    if (list.style.getPropertyValue(property) !== pixels) list.style.setProperty(property, pixels);
  }
  return { chrome, gap, paddingTop: Number.parseFloat(paddingTop) || 0 };
}

export function thumbnailSpacerHeight(canvasHeight: number, rows: number): string {
  return `calc(${canvasHeight}px + ${rows} * var(--vellum-thumb-row-chrome, 0px) + ${rows - 1} * var(--vellum-thumb-row-gap, 0px))`;
}

const offsetsByPageList = new WeakMap<
  readonly PageInfo[],
  { rotation: Rotation; offsets: Readonly<Float64Array> }
>();

/** Shared canvas height prefix sums for the sidebar spacers and scroll coordinates. */
export function thumbnailOffsets(
  pages: readonly PageInfo[],
  rotation: Rotation = 0,
): Readonly<Float64Array> {
  const cached = offsetsByPageList.get(pages);
  if (cached?.rotation === rotation) return cached.offsets;
  const offsets = new Float64Array(pages.length + 1);
  for (let index = 0; index < pages.length; index++) {
    offsets[index + 1] = offsets[index] + thumbnailCanvasSize(pages[index], rotation).height;
  }
  offsetsByPageList.set(pages, { rotation, offsets });
  return offsets;
}

/**
 * Listens for `scrollend` on the thumbnail sidebar container with a bounded fallback
 * timeout so programmatic scroll sync clears its feedback guard deterministically (#4077).
 */
export function attachThumbScrollEndGuard(
  sidebar: HTMLElement | null | undefined,
  onSettled: () => void,
  fallbackMs = 250,
): () => void {
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    sidebar?.removeEventListener?.("scrollend", done);
    onSettled();
  };
  const timer = setTimeout(done, fallbackMs);
  sidebar?.addEventListener?.("scrollend", done, { once: true });
  return done;
}
