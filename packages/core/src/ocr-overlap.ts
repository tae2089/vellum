import type { NormalizedRect, PageTextContent, TextSpan } from "./types.js";

/** Intersects an OCR rectangle with the page. Invalid or zero-area boxes are discarded. */
export function normalizeOcrRect(rect: NormalizedRect): NormalizedRect | null {
  if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)) return null;
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  // Keep the original far edges when moving the origin onto the page.
  const width = Math.min(1 - left, rect.width - (left - rect.left));
  const height = Math.min(1 - top, rect.height - (top - rect.top));
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

function intersectionArea(a: NormalizedRect, b: NormalizedRect): number {
  const x1 = Math.max(a.left, b.left);
  const y1 = Math.max(a.top, b.top);
  const x2 = Math.min(a.left + a.width, b.left + b.width);
  const y2 = Math.min(a.top + a.height, b.top + b.height);
  if (x2 <= x1 || y2 <= y1) {
    return 0;
  }
  return (x2 - x1) * (y2 - y1);
}

function area(rect: NormalizedRect): number {
  return rect.width * rect.height;
}

function rectsEqual(a: NormalizedRect, b: NormalizedRect): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/** Uses candidate coverage for different text, and coverage of the smaller box for matching text. */
export function overlapsExistingSpans(
  candidate: NormalizedRect,
  text: string,
  existingSpans: readonly TextSpan[],
  threshold: number,
): boolean {
  const candidateArea = area(candidate);
  const normalizedText = text.normalize("NFC");
  for (const span of existingSpans) {
    const overlap = intersectionArea(candidate, span.rect);
    if (overlap <= 0) continue;
    if (overlap / candidateArea >= threshold) return true;
    if (
      overlap / area(span.rect) >= threshold &&
      span.text.trim().normalize("NFC") === normalizedText
    ) {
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
    const overlap = intersectionArea(candidate, span.rect);
    if (overlap > 0 && overlap / Math.min(area(candidate), area(span.rect)) >= threshold) {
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
