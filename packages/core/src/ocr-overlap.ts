import type { NormalizedRect, PageTextContent, TextSpan } from "./types.js";

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function normalizeOcrRect(rect: NormalizedRect): NormalizedRect {
  const left = clamp01(rect.left);
  const top = clamp01(rect.top);
  return {
    left,
    top,
    width: Math.max(0, Math.min(1 - left, rect.width)),
    height: Math.max(0, Math.min(1 - top, rect.height)),
  };
}

export function computeOverlapRatio(a: NormalizedRect, b: NormalizedRect): number {
  const x1 = Math.max(a.left, b.left);
  const y1 = Math.max(a.top, b.top);
  const x2 = Math.min(a.left + a.width, b.left + b.width);
  const y2 = Math.min(a.top + a.height, b.top + b.height);
  if (x2 <= x1 || y2 <= y1) {
    return 0;
  }
  const inter = (x2 - x1) * (y2 - y1);
  const areaA = a.width * a.height;
  const areaB = b.width * b.height;
  const minArea = Math.min(areaA, areaB);
  return minArea > 0 ? inter / minArea : 0;
}

function rectsEqual(a: NormalizedRect, b: NormalizedRect): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/** Returns true only when `candidate` actually overlaps an existing span (`ratio > 0`) at or above `threshold` (#1348). */
export function overlapsExistingSpans(
  candidate: NormalizedRect,
  existingSpans: readonly TextSpan[],
  threshold: number,
): boolean {
  for (const span of existingSpans) {
    const ratio = computeOverlapRatio(candidate, span.rect);
    if (ratio > 0 && ratio >= threshold) {
      return true;
    }
  }
  return false;
}

/** Returns true when the exact same text was already accepted at the same or overlapping location in this batch (#1348). */
export function isDuplicateAcceptedSpan(
  candidate: NormalizedRect,
  text: string,
  acceptedSpans: readonly TextSpan[],
  threshold: number,
): boolean {
  for (const span of acceptedSpans) {
    if (span.text !== text) {
      continue;
    }
    if (rectsEqual(candidate, span.rect)) {
      return true;
    }
    const ratio = computeOverlapRatio(candidate, span.rect);
    if (ratio > 0 && ratio >= threshold) {
      return true;
    }
  }
  return false;
}

export function clonePageText(page: PageTextContent): PageTextContent {
  return {
    pageIndex: page.pageIndex,
    pageWidth: page.pageWidth,
    pageHeight: page.pageHeight,
    fullText: page.fullText,
    spans: page.spans.map((s) => ({ ...s, rect: { ...s.rect } })),
  };
}
