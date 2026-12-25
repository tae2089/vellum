import { buildOfficeSearchRegex, findPageTextMatches } from "./adapters/office-adapter.js";
import type {
  NormalizedRect,
  PageTextContent,
  SearchMatch,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "./types.js";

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

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function normalizeRect(rect: NormalizedRect): NormalizedRect {
  const left = clamp01(rect.left);
  const top = clamp01(rect.top);
  return {
    left,
    top,
    width: Math.max(0, Math.min(1 - left, rect.width)),
    height: Math.max(0, Math.min(1 - top, rect.height)),
  };
}

function computeOverlapRatio(a: NormalizedRect, b: NormalizedRect): number {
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

function overlapsExistingSpans(
  candidate: NormalizedRect,
  existingSpans: TextSpan[],
  threshold: number,
): boolean {
  for (const span of existingSpans) {
    if (computeOverlapRatio(candidate, span.rect) >= threshold) {
      return true;
    }
  }
  return false;
}

/**
 * Merges OCR bounding-box words into an existing `PageTextContent` without duplicating
 * regions that already have selectable native PDF text.
 */
export function mergeOcrWithPageText(
  existing: PageTextContent,
  ocrResult: OcrPageResult,
  options: MergeOcrOptions = {},
): PageTextContent {
  const minConfidence = options.minConfidence ?? 0.2;
  const overlapThreshold = options.overlapThreshold ?? 0.5;
  const spans: TextSpan[] = existing.spans.map((s) => ({ ...s, rect: { ...s.rect } }));
  let fullText = existing.fullText;

  for (const word of ocrResult.words) {
    const trimmed = word.text.trim();
    if (!trimmed) {
      continue;
    }
    if (word.confidence !== undefined && word.confidence < minConfidence) {
      continue;
    }
    const rect = normalizeRect(word.rect);
    if (overlapsExistingSpans(rect, existing.spans, overlapThreshold)) {
      continue;
    }
    if (fullText.length > 0 && !/\s$/.test(fullText)) {
      fullText += " ";
    }
    const charStart = fullText.length;
    fullText += trimmed;
    const charEnd = fullText.length;
    const fontSize = Math.max(8, Math.round(rect.height * existing.pageHeight));
    spans.push({
      text: trimmed,
      rect,
      fontSize,
      charStart,
      charEnd,
    });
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
}

export interface DocumentOcrReport {
  pages: PageTextContent[];
  failures: OcrPageFailure[];
  blockedReason?: string;
}

/**
 * Runs an `OcrProvider` over the given scanned pages, preserving successful results
 * and existing page text when individual pages fail.
 */
export async function runDocumentOcrWithReport(
  pages: DocumentOcrPageTask[],
  provider: OcrProvider,
  options: DocumentOcrOptions = {},
): Promise<DocumentOcrReport> {
  if (options.localOnly && options.providerLocality?.[provider.id] !== "local") {
    const blockedReason = `OCR provider "${provider.id}" blocked by localOnly policy.`;
    const failures = pages.map((t) => ({ pageIndex: t.existing.pageIndex, error: blockedReason }));
    for (const f of failures) options.onPageError?.(f);
    return {
      pages: pages.map((t) => ({
        pageIndex: t.existing.pageIndex,
        pageWidth: t.existing.pageWidth,
        pageHeight: t.existing.pageHeight,
        fullText: t.existing.fullText,
        spans: t.existing.spans.map((s) => ({ ...s, rect: { ...s.rect } })),
      })),
      failures,
      blockedReason,
    };
  }
  const merged: PageTextContent[] = [];
  const failures: OcrPageFailure[] = [];
  for (const task of pages) {
    try {
      const ocrResult = await provider.recognizePage(task.input);
      merged.push(mergeOcrWithPageText(task.existing, ocrResult, options));
    } catch (err) {
      const failure: OcrPageFailure = {
        pageIndex: task.existing.pageIndex,
        error: err instanceof Error ? err.message : String(err),
      };
      failures.push(failure);
      options.onPageError?.(failure);
      merged.push({
        pageIndex: task.existing.pageIndex,
        pageWidth: task.existing.pageWidth,
        pageHeight: task.existing.pageHeight,
        fullText: task.existing.fullText,
        spans: task.existing.spans.map((s) => ({ ...s, rect: { ...s.rect } })),
      });
    }
  }
  return { pages: merged, failures };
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
