import type { PageInfo, Rotation } from "@vellum/core";

export function thumbnailScale(page: PageInfo, rotation: Rotation): number {
  // Apply the sidebar's 160px width cap to both dimensions before rendering.
  const viewWidth = rotation === 90 || rotation === 270 ? page.height : page.width;
  return Math.min(140 / page.width, 160 / viewWidth, 0.35);
}

const THUMB_ITEM_CHROME_PX = 36;

/** Estimates rendered thumbnail item height from page aspect ratio and sidebar scale (#4077). */
export function estimateThumbItemHeight(page: PageInfo, rotation: Rotation = 0): number {
  const scale = thumbnailScale(page, rotation);
  const swapped = rotation === 90 || rotation === 270;
  const canvasHeight = Math.round((swapped ? page.width : page.height) * scale);
  return Math.max(64, Math.min(260, canvasHeight + THUMB_ITEM_CHROME_PX));
}

/** Computes average thumbnail item height across up to 64 pages (#4077). */
export function computeAverageThumbHeight(
  pages: readonly PageInfo[],
  rotation: Rotation = 0,
): number {
  if (pages.length === 0) return 160;
  const sampleCount = Math.min(pages.length, 64);
  let total = 0;
  for (let i = 0; i < sampleCount; i++) {
    const page = pages[i];
    if (page) total += estimateThumbItemHeight(page, rotation);
  }
  return Math.max(64, Math.round(total / sampleCount));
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
