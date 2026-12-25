import {
  detectPiiInPages,
  type PiiCategory,
  type PiiDetectionOptions,
} from "./pdf-pii-sanitize.js";

export interface PiiDetectionSummary {
  total: number;
  counts: Record<PiiCategory, number>;
}

/**
 * Returns aggregate PII counts per predefined category without exposing raw matched values,
 * masked previews, custom labels, or document offsets (#884).
 */
export function summarizePiiInPages(
  pages: readonly { pageIndex: number; text: string }[],
  options: PiiDetectionOptions = {},
): PiiDetectionSummary {
  const counts: Record<PiiCategory, number> = {
    "kr-rrn": 0,
    "credit-card": 0,
    email: 0,
    phone: 0,
    ssn: 0,
    custom: 0,
  };
  const matches = detectPiiInPages(pages, options);
  for (const m of matches) {
    counts[m.category] = (counts[m.category] ?? 0) + 1;
  }
  return { total: matches.length, counts };
}
