import { buildOfficeSearchRegex, findPageTextMatches } from "./adapters/office-adapter.js";
import { VellumError } from "./errors.js";
import {
  clonePageText,
  isDuplicateAcceptedSpan,
  normalizeOcrRect,
  overlapsExistingSpans,
} from "./ocr-overlap.js";
import {
  buildOcrConfidenceSummary,
  createEmptyStatusSummary,
  type OcrConfidenceSummary,
  type OcrConfidenceTotals,
  type OcrPageConfidenceSummary,
  type OcrPageSummaryStatus,
  summarizeOcrPageWords,
} from "./ocr-summary.js";
import { runWithAbortAndTimeout } from "./pdf-signing-guards.js";
import type {
  NormalizedRect,
  PageTextContent,
  SearchMatch,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "./types.js";

export {
  buildOcrConfidenceSummary,
  type OcrConfidenceSummary,
  type OcrConfidenceTotals,
  type OcrPageConfidenceSummary,
  type OcrPageSummaryStatus,
  summarizeOcrPageWords,
};

const DEFAULT_MIN_CONFIDENCE = 0.2;
const DEFAULT_OVERLAP_THRESHOLD = 0.5;

export interface OcrWordBox {
  text: string;
  rect: NormalizedRect;
  /** Optional recognition confidence in [0, 1]. */
  confidence?: number;
}

export interface OcrPageInput {
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  /** Rasterized page image bytes (e.g. PNG/JPEG/RGBA payload expected by the provider). */
  imageData: Uint8Array;
  mimeType?: string;
  languages?: string[];
  /** Optional AbortSignal forwarded for cooperative cancellation when timeout/signal is set (#1334). */
  signal?: AbortSignal;
}

export interface OcrPageResult {
  pageIndex: number;
  words: OcrWordBox[];
  language?: string;
  elapsedMs?: number;
}

/**
 * Swappable OCR backend interface (client-side WASM OCR or server-side OCR API).
 */
export interface OcrProvider {
  readonly id: string;
  recognizePage(input: OcrPageInput): Promise<OcrPageResult>;
  dispose?(): void;
}

export interface MergeOcrOptions {
  /** Minimum word confidence in [0, 1] to include (default: 0.2). */
  minConfidence?: number;
  /** Overlap ratio threshold against existing text spans above which OCR word is skipped (default: 0.5). */
  overlapThreshold?: number;
}

export interface DocumentOcrPageTask {
  existing: PageTextContent;
  input: OcrPageInput;
}

/**
 * Merges OCR bounding-box words into an existing `PageTextContent` without duplicating
 * regions that already have selectable native PDF text or duplicate detections in the same batch.
 * Words must have a non-empty intersection with the page to be included.
 */
export function mergeOcrWithPageText(
  existing: PageTextContent,
  ocrResult: OcrPageResult,
  options: MergeOcrOptions = {},
): PageTextContent {
  if (ocrResult.pageIndex !== existing.pageIndex) {
    throw new VellumError(
      "INVALID_PAGE_INDEX",
      `OCR pageIndex mismatch: expected=${existing.pageIndex}, received=${ocrResult.pageIndex}.`,
    );
  }
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const rawThreshold = options.overlapThreshold ?? DEFAULT_OVERLAP_THRESHOLD;
  const overlapThreshold = Number.isFinite(rawThreshold)
    ? Math.max(0, rawThreshold)
    : DEFAULT_OVERLAP_THRESHOLD;
  const spans: TextSpan[] = existing.spans.map((s) => ({ ...s, rect: { ...s.rect } }));
  const acceptedSpans: TextSpan[] = [];
  let fullText = existing.fullText;

  for (const word of ocrResult.words) {
    const trimmed = word.text.trim();
    if (!trimmed) {
      continue;
    }
    if (word.confidence !== undefined && word.confidence < minConfidence) {
      continue;
    }
    const rect = normalizeOcrRect(word.rect);
    if (
      !rect ||
      overlapsExistingSpans(rect, existing.spans, overlapThreshold) ||
      isDuplicateAcceptedSpan(rect, trimmed, acceptedSpans, overlapThreshold)
    ) {
      continue;
    }
    if (fullText.length > 0 && !/\s$/.test(fullText)) {
      fullText += " ";
    }
    const charStart = fullText.length;
    fullText += trimmed;
    const charEnd = fullText.length;
    const fontSize = Math.max(8, Math.round(rect.height * existing.pageHeight));
    const span: TextSpan = {
      text: trimmed,
      rect,
      fontSize,
      charStart,
      charEnd,
    };
    spans.push(span);
    acceptedSpans.push(span);
  }

  return {
    pageIndex: existing.pageIndex,
    pageWidth: existing.pageWidth,
    pageHeight: existing.pageHeight,
    fullText,
    spans,
  };
}

export interface OcrPageFailure {
  pageIndex: number;
  error: string;
}

export type OcrProviderLocality = "local" | "remote";

export interface DocumentOcrOptions extends MergeOcrOptions {
  onPageError?: (failure: OcrPageFailure) => void;
  /** Host-reviewed map declaring whether each provider ID executes locally or remotely (#908). */
  providerLocality?: Readonly<Record<string, OcrProviderLocality>>;
  /** When true, rejects remote or unclassified providers without invoking `recognizePage` (#908). */
  localOnly?: boolean;
  /** Optional per-page recognition timeout in milliseconds (#1334). */
  pageTimeoutMs?: number;
  /** Optional AbortSignal to cancel the entire OCR job (#1334). */
  signal?: AbortSignal;
  /** When true, attaches a textless pre-merge confidence breakdown summary to the report (#1139). */
  includeSummary?: boolean;
}

export interface DocumentOcrReport {
  pages: PageTextContent[];
  failures: OcrPageFailure[];
  blockedReason?: string;
  /** True when the OCR job was cancelled via `options.signal` (#1334). */
  cancelled?: boolean;
  /** Optional textless pre-merge confidence summary when `options.includeSummary` is true (#1139). */
  summary?: OcrConfidenceSummary;
}

interface TaskOutcome {
  page: PageTextContent;
  summary: OcrPageConfidenceSummary;
  failure?: OcrPageFailure;
  cancelled?: boolean;
}

function recordFailure(
  existing: PageTextContent,
  error: string,
  onPageError?: (failure: OcrPageFailure) => void,
): TaskOutcome {
  const failure: OcrPageFailure = { pageIndex: existing.pageIndex, error };
  onPageError?.(failure);
  return {
    page: clonePageText(existing),
    summary: createEmptyStatusSummary(existing.pageIndex, "failed"),
    failure,
  };
}

async function recognizeTaskPage(
  task: DocumentOcrPageTask,
  provider: OcrProvider,
  options: DocumentOcrOptions,
): Promise<OcrPageResult> {
  if (options.pageTimeoutMs === undefined && options.signal === undefined) {
    return provider.recognizePage(task.input);
  }
  return runWithAbortAndTimeout(
    (pageSignal) => provider.recognizePage({ ...task.input, signal: pageSignal }),
    {
      timeoutMs: options.pageTimeoutMs,
      signal: options.signal,
      label: `OCR page ${task.existing.pageIndex}`,
      errorCode: "PAGE_OPERATION_FAILED",
    },
  );
}

async function processDocumentOcrTask(
  task: DocumentOcrPageTask,
  provider: OcrProvider,
  options: DocumentOcrOptions,
  minConfidence: number,
): Promise<TaskOutcome> {
  if (options.signal?.aborted) {
    return {
      page: clonePageText(task.existing),
      summary: createEmptyStatusSummary(task.existing.pageIndex, "cancelled"),
      cancelled: true,
    };
  }
  if (task.input.pageIndex !== task.existing.pageIndex) {
    return recordFailure(
      task.existing,
      `OCR pageIndex mismatch: existing=${task.existing.pageIndex}, input=${task.input.pageIndex}.`,
      options.onPageError,
    );
  }
  try {
    const ocrResult = await recognizeTaskPage(task, provider, options);
    if (options.signal?.aborted) {
      return {
        page: clonePageText(task.existing),
        summary: createEmptyStatusSummary(task.existing.pageIndex, "cancelled"),
        cancelled: true,
      };
    }
    if (
      ocrResult.pageIndex !== task.existing.pageIndex ||
      ocrResult.pageIndex !== task.input.pageIndex
    ) {
      return recordFailure(
        task.existing,
        `OCR pageIndex mismatch: expected=${task.existing.pageIndex}, received=${ocrResult.pageIndex}.`,
        options.onPageError,
      );
    }
    const summary = summarizeOcrPageWords(task.existing.pageIndex, ocrResult.words, minConfidence);
    return { page: mergeOcrWithPageText(task.existing, ocrResult, options), summary };
  } catch (err) {
    if (options.signal?.aborted) {
      return {
        page: clonePageText(task.existing),
        summary: createEmptyStatusSummary(task.existing.pageIndex, "cancelled"),
        cancelled: true,
      };
    }
    return recordFailure(
      task.existing,
      err instanceof Error ? err.message : String(err),
      options.onPageError,
    );
  }
}

function buildBlockedOcrReport(
  pages: readonly DocumentOcrPageTask[],
  providerId: string,
  minConfidence: number,
  options: DocumentOcrOptions,
): DocumentOcrReport {
  const blockedReason = `OCR provider "${providerId}" blocked by localOnly policy.`;
  const failures = pages.map((t) => ({ pageIndex: t.existing.pageIndex, error: blockedReason }));
  for (const f of failures) options.onPageError?.(f);
  const report: DocumentOcrReport = {
    pages: pages.map((t) => clonePageText(t.existing)),
    failures,
    blockedReason,
  };
  if (options.includeSummary) {
    report.summary = buildOcrConfidenceSummary(
      pages.map((t) => createEmptyStatusSummary(t.existing.pageIndex, "blocked")),
      minConfidence,
    );
  }
  return report;
}

/**
 * Runs an `OcrProvider` over the given scanned pages, preserving successful results
 * and existing page text when individual pages fail, mismatch, time out, or are cancelled.
 */
export async function runDocumentOcrWithReport(
  pages: DocumentOcrPageTask[],
  provider: OcrProvider,
  options: DocumentOcrOptions = {},
): Promise<DocumentOcrReport> {
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  if (options.localOnly && options.providerLocality?.[provider.id] !== "local") {
    return buildBlockedOcrReport(pages, provider.id, minConfidence, options);
  }
  if (
    options.pageTimeoutMs !== undefined &&
    (!Number.isFinite(options.pageTimeoutMs) || options.pageTimeoutMs <= 0)
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "OCR pageTimeoutMs must be a positive finite number.",
    );
  }
  const merged: PageTextContent[] = [];
  const failures: OcrPageFailure[] = [];
  const pageSummaries: OcrPageConfidenceSummary[] = [];
  let cancelled = false;
  for (const task of pages) {
    const outcome = await processDocumentOcrTask(task, provider, options, minConfidence);
    merged.push(outcome.page);
    if (options.includeSummary) pageSummaries.push(outcome.summary);
    if (outcome.failure) failures.push(outcome.failure);
    if (outcome.cancelled) cancelled = true;
  }
  const report: DocumentOcrReport = { pages: merged, failures };
  if (cancelled) report.cancelled = true;
  if (options.includeSummary) {
    report.summary = buildOcrConfidenceSummary(pageSummaries, minConfidence);
  }
  return report;
}

/**
 * Runs an `OcrProvider` over the given scanned pages and merges results into each page's text layer.
 */
export async function runDocumentOcr(
  pages: DocumentOcrPageTask[],
  provider: OcrProvider,
  options: DocumentOcrOptions = {},
): Promise<PageTextContent[]> {
  const report = await runDocumentOcrWithReport(pages, provider, options);
  return report.pages;
}

/**
 * Searches merged OCR + native `PageTextContent[]` pages supporting literal, whole-word,
 * regex, and multi-word phrase queries within each page.
 */
export function searchMergedPages(
  pages: PageTextContent[],
  query: string,
  options: SearchOptions = {},
): SearchResult {
  const regex = buildOfficeSearchRegex(query, options);
  if (!regex) {
    return { query, matches: [] };
  }
  const matches: SearchMatch[] = [];
  for (const page of pages) {
    matches.push(...findPageTextMatches(page.pageIndex, page.fullText, page.spans, regex));
  }
  return { query, matches };
}
