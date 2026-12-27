import type { OcrWordBox } from "./ocr.js";

export type OcrPageSummaryStatus = "recognized" | "empty" | "failed" | "blocked" | "cancelled";

export interface OcrPageConfidenceSummary {
  pageIndex: number;
  status: OcrPageSummaryStatus;
  /** Number of non-empty pre-merge words with finite confidence >= minConfidence. */
  atOrAboveThreshold: number;
  /** Number of non-empty pre-merge words with finite confidence < minConfidence. */
  belowThreshold: number;
  /** Number of non-empty pre-merge words without finite confidence (never treated as high confidence). */
  missingConfidence: number;
  /** Total non-empty pre-merge words counted for this page. */
  totalWords: number;
  /** True when the page failed, was blocked/cancelled, or contains below-threshold or missing-confidence words. */
  needsReview: boolean;
}

export interface OcrConfidenceTotals {
  pages: number;
  recognizedPages: number;
  emptyPages: number;
  failedPages: number;
  blockedPages: number;
  cancelledPages: number;
  atOrAboveThreshold: number;
  belowThreshold: number;
  missingConfidence: number;
  totalWords: number;
}

export interface OcrConfidenceSummary {
  minConfidence: number;
  pages: OcrPageConfidenceSummary[];
  totals: OcrConfidenceTotals;
  /** Explicit flag indicating that summary counts do not guarantee OCR recognition accuracy. */
  accuracyGuaranteed: false;
  disclaimer: string;
}

export const OCR_ACCURACY_DISCLAIMER =
  "Confidence counts summarize pre-merge OCR word metadata only and do not guarantee recognition accuracy.";

/**
 * Counts pre-merge OCR words by confidence bucket without storing raw text,
 * coordinates, page images, or error messages (#1139).
 */
export function summarizeOcrPageWords(
  pageIndex: number,
  words: readonly OcrWordBox[],
  minConfidence: number,
): OcrPageConfidenceSummary {
  let atOrAboveThreshold = 0;
  let belowThreshold = 0;
  let missingConfidence = 0;

  for (const word of words) {
    if (!word.text.trim()) {
      continue;
    }
    if (typeof word.confidence !== "number" || !Number.isFinite(word.confidence)) {
      missingConfidence += 1;
    } else if (word.confidence < minConfidence) {
      belowThreshold += 1;
    } else {
      atOrAboveThreshold += 1;
    }
  }

  const totalWords = atOrAboveThreshold + belowThreshold + missingConfidence;
  return {
    pageIndex,
    status: totalWords === 0 ? "empty" : "recognized",
    atOrAboveThreshold,
    belowThreshold,
    missingConfidence,
    totalWords,
    needsReview: belowThreshold > 0 || missingConfidence > 0,
  };
}

/** Creates a textless zero-count summary entry for failed, blocked, or cancelled pages (#1139). */
export function createEmptyStatusSummary(
  pageIndex: number,
  status: "failed" | "blocked" | "cancelled",
): OcrPageConfidenceSummary {
  return {
    pageIndex,
    status,
    atOrAboveThreshold: 0,
    belowThreshold: 0,
    missingConfidence: 0,
    totalWords: 0,
    needsReview: true,
  };
}

/** Aggregates per-page textless summaries into a document-level `OcrConfidenceSummary` (#1139). */
export function buildOcrConfidenceSummary(
  pageSummaries: readonly OcrPageConfidenceSummary[],
  minConfidence: number,
): OcrConfidenceSummary {
  const totals: OcrConfidenceTotals = {
    pages: pageSummaries.length,
    recognizedPages: 0,
    emptyPages: 0,
    failedPages: 0,
    blockedPages: 0,
    cancelledPages: 0,
    atOrAboveThreshold: 0,
    belowThreshold: 0,
    missingConfidence: 0,
    totalWords: 0,
  };

  for (const page of pageSummaries) {
    if (page.status === "recognized") totals.recognizedPages += 1;
    else if (page.status === "empty") totals.emptyPages += 1;
    else if (page.status === "failed") totals.failedPages += 1;
    else if (page.status === "blocked") totals.blockedPages += 1;
    else totals.cancelledPages += 1;

    totals.atOrAboveThreshold += page.atOrAboveThreshold;
    totals.belowThreshold += page.belowThreshold;
    totals.missingConfidence += page.missingConfidence;
    totals.totalWords += page.totalWords;
  }

  return {
    minConfidence,
    pages: pageSummaries.map((page) => ({ ...page })),
    totals,
    accuracyGuaranteed: false,
    disclaimer: OCR_ACCURACY_DISCLAIMER,
  };
}
