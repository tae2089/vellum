import type { FormFieldDraft } from "./form-builder.js";
import type { NormalizedRect } from "./types.js";

export const DEFAULT_FIELD_WIDTH = 0.3;
export const DEFAULT_FIELD_HEIGHT = 0.05;

const DEFAULT_COLUMNS = [0.1, 0.5] as const;
const DEFAULT_START_TOP = 0.1;
const DEFAULT_STEP_Y = 0.08;
const DEFAULT_MAX_TOP = 0.85;
const FALLBACK_MARGIN = 0.02;
const FALLBACK_STEP_X = 0.05;
const FALLBACK_STEP_Y = 0.02;
const OVERLAP_EPSILON = 1e-6;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Clamps a normalized rect so the entire box stays within `[0..1] x [0..1]` (#587). */
export function clampFieldRect(rect: NormalizedRect): NormalizedRect {
  const left = Math.max(0, Math.min(0.99, clamp01(rect.left)));
  const top = Math.max(0, Math.min(0.99, clamp01(rect.top)));
  const width = Math.max(0.01, Math.min(1 - left, Number.isFinite(rect.width) ? rect.width : 0.1));
  const height = Math.max(
    0.01,
    Math.min(1 - top, Number.isFinite(rect.height) ? rect.height : 0.04),
  );
  return { left, top, width, height };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Returns true when two normalized rectangles share positive interior area. */
export function rectsOverlap(a: NormalizedRect, b: NormalizedRect): boolean {
  const aRight = a.left + a.width;
  const aBottom = a.top + a.height;
  const bRight = b.left + b.width;
  const bBottom = b.top + b.height;
  return (
    a.left < bRight - OVERLAP_EPSILON &&
    aRight > b.left + OVERLAP_EPSILON &&
    a.top < bBottom - OVERLAP_EPSILON &&
    aBottom > b.top + OVERLAP_EPSILON
  );
}

function hasOverlap(candidate: NormalizedRect, rects: readonly NormalizedRect[]): boolean {
  return rects.some((existing) => rectsOverlap(candidate, existing));
}

function findPrimarySlot(
  rects: readonly NormalizedRect[],
  width: number,
  height: number,
): NormalizedRect | null {
  for (const colLeft of DEFAULT_COLUMNS) {
    if (colLeft + width > 1) continue;
    for (
      let top = DEFAULT_START_TOP;
      top <= DEFAULT_MAX_TOP + OVERLAP_EPSILON;
      top += DEFAULT_STEP_Y
    ) {
      const candidate: NormalizedRect = {
        left: round2(colLeft),
        top: round2(top),
        width,
        height,
      };
      if (candidate.top + candidate.height > 1) continue;
      if (!hasOverlap(candidate, rects)) return candidate;
    }
  }
  return null;
}

function findFallbackSlot(
  rects: readonly NormalizedRect[],
  width: number,
  height: number,
): NormalizedRect | null {
  const maxLeft = 1 - FALLBACK_MARGIN - width;
  const maxTop = 1 - FALLBACK_MARGIN - height;
  for (let top = FALLBACK_MARGIN; top <= maxTop + OVERLAP_EPSILON; top += FALLBACK_STEP_Y) {
    for (let left = FALLBACK_MARGIN; left <= maxLeft + OVERLAP_EPSILON; left += FALLBACK_STEP_X) {
      const candidate: NormalizedRect = {
        left: round2(left),
        top: round2(top),
        width,
        height,
      };
      if (!hasOverlap(candidate, rects)) return candidate;
    }
  }
  return null;
}

function findBoundarySlot(
  rects: readonly NormalizedRect[],
  width: number,
  height: number,
): NormalizedRect | null {
  const obstacles = rects
    .filter(
      (rect) =>
        rect.width > 0 &&
        rect.height > 0 &&
        Number.isFinite(rect.left + rect.width) &&
        Number.isFinite(rect.top + rect.height),
    )
    .sort((a, b) => a.left - b.left);
  // Any fitting rectangle can slide up until it reaches the page top or an obstacle's bottom.
  const tops = new Set([0]);
  for (const rect of obstacles) {
    const bottom = rect.top + rect.height;
    if (bottom > 0 && bottom + height <= 1) tops.add(bottom);
  }
  for (const top of [...tops].sort((a, b) => a - b)) {
    const bottom = top + height;
    let left = 0;
    // Moving left to right, skip past each obstacle that cuts into the current candidate.
    for (const rect of obstacles) {
      if (rect.left >= left + width) break;
      if (rect.top >= bottom || rect.top + rect.height <= top) continue;
      left = Math.max(left, rect.left + rect.width);
    }
    if (left + width <= 1) return { left, top, width, height };
  }
  return null;
}

/**
 * Finds the next non-overlapping normalized rectangle on a single page (#1526).
 * Checks standard column/row slots first so deleting a middle field reuses its open gap,
 * then checks the finer grid and the free space along field boundaries (#4148).
 */
export function findNextAvailableFieldRect(
  fieldsOnPage: readonly FormFieldDraft[],
  size?: { width?: number; height?: number },
): NormalizedRect | null {
  const width = size?.width ?? DEFAULT_FIELD_WIDTH;
  const height = size?.height ?? DEFAULT_FIELD_HEIGHT;
  if (!(width > 0 && width <= 1 && height > 0 && height <= 1)) return null;
  const rects = fieldsOnPage.map((f) => f.rect);
  return (
    findPrimarySlot(rects, width, height) ??
    findFallbackSlot(rects, width, height) ??
    findBoundarySlot(rects, width, height)
  );
}
