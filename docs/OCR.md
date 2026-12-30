# OCR Pipeline, Reporting & Searchable PDF Scope

This document describes the OCR reporting summary, searchable PDF confidence threshold scope, execution guards, page-index validation, and merge deduplication behavior in `@vellum-sdk/core`.

## 1. Textless Confidence Summary (`#1139`)

Pass `includeSummary: true` to `runDocumentOcrWithReport()` to attach an optional `report.summary` (`OcrConfidenceSummary`).

- **Pre-merge counting**: Per-page counts (`atOrAboveThreshold`, `belowThreshold`, `missingConfidence`, `totalWords`) are computed from the provider's raw `OcrPageResult.words` **before** merging, so words later excluded by confidence filtering, overlap detection, or duplicate removal are still reflected.
- **Threshold boundary**: Finite confidence values `>= minConfidence` (default `0.2`) count as `atOrAboveThreshold`; finite values `< minConfidence` count as `belowThreshold`.
- **Missing confidence**: Words whose `confidence` is `undefined` or non-finite (`NaN`, `Infinity`, `-Infinity`) are counted under `missingConfidence` and are **never** treated as high confidence.
- **Status distinction**: Each page entry has an explicit status:
  - `recognized`: provider succeeded with at least one non-empty word.
  - `empty`: provider succeeded with zero non-empty words.
  - `failed`: provider threw, timed out, or returned a mismatched `pageIndex`.
  - `blocked`: blocked by `localOnly` policy without invoking the provider.
  - `cancelled`: skipped or interrupted because the job `AbortSignal` was aborted.
- **Privacy & minimal surface**: `report.summary` contains only counts, page indices, status flags, `minConfidence`, `accuracyGuaranteed: false`, and the fixed disclaimer string. It never includes raw OCR text, bounding-box coordinates, page images, or raw error messages.
- **Selection & merge unchanged**: Enabling `includeSummary` does not alter provider selection, `localOnly` checks, or `mergeOcrWithPageText()` merge rules.

> **Accuracy Disclaimer**: Confidence counts summarize pre-merge OCR word metadata only and **do not guarantee recognition accuracy**. A page with high-confidence word counts may still contain misrecognized characters and require human review.

## 2. Searchable PDF Confidence Threshold Scope (`#1234`)

`exportSearchablePdf(pdfBytes, ocrPages, pageSizes, { minConfidence })` burns OCR word boxes into a PDF as an invisible Unicode text layer (`3 Tr`, Type0 Identity-H `/F_OCR`) via an incremental update.

- **Default threshold**: `0.2` when `minConfidence` is omitted.
- **Custom threshold**: Words with `confidence < minConfidence` are omitted; words with `confidence >= minConfidence` (including exact boundary equality) and words without a `confidence` value are written to the new invisible text layer.
- **All-excluded pages**: If every word across all provided pages is filtered out (or empty), `exportSearchablePdf()` returns the original `pdfBytes` untouched without adding `/F_OCR` or `3 Tr` streams.
- **Scope limitation**: `minConfidence` applies **only to newly added OCR text**. It **never** deletes, modifies, or redacts original page images or existing native PDF text streams (existing `/Contents` streams are wrapped in `q` / `Q` and preserved).

## 3. Per-Page Timeout & Whole-Job Cancellation (`#1334`)

`DocumentOcrOptions` accepts:

- `pageTimeoutMs`: Positive finite per-page timeout in milliseconds. A timed-out page is recorded in `failures` and reported via `onPageError`, its existing page text is preserved, and processing **continues** to the remaining pages.
- `signal`: Optional `AbortSignal` to cancel the entire OCR job. Once aborted, no new page requests are dispatched to the provider, any in-flight late result is ignored without modifying page text, remaining pages preserve their existing text, and `report.cancelled` is set to `true`.

When either option is set, a per-page `AbortSignal` is forwarded on `OcrPageInput.signal` for cooperative cancellation while non-cooperative hanging providers remain bounded by `Promise.race`.

## 4. `pageIndex` Validation (`#1344`)

- `runDocumentOcrWithReport()` checks `input.pageIndex === existing.pageIndex` before calling the provider, and `result.pageIndex === existing.pageIndex === input.pageIndex` before summarizing or merging.
- On mismatch, the existing page text is preserved, the page is recorded in `failures` and `onPageError`, and valid pages continue normally.
- Calling `mergeOcrWithPageText()` directly with `ocrResult.pageIndex !== existing.pageIndex` throws `VellumError("INVALID_PAGE_INDEX", ...)`.

## 5. Overlap & Duplicate Deduplication (`#1348`)

- Non-overlapping rectangles (`overlapRatio === 0`) are **never** discarded, even when `overlapThreshold` is `0`.
- Existing native spans are protected when `overlapRatio > 0 && overlapRatio >= overlapThreshold`.
- Identical OCR words emitted multiple times at the same or overlapping location within the same page batch are kept only once, while repeated identical words at distinct locations are each preserved.
