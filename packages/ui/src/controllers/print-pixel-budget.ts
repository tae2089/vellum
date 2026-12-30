import type { PageInfo, Rotation } from "@vellum-sdk/core";

export const DEFAULT_PRINT_MAX_TOTAL_PIXELS = 64_000_000;
export const DEFAULT_PRINT_MAX_PAGE_PIXELS = 16_000_000;
export const DEFAULT_PRINT_MIN_SCALE = 0.25;
const FALLBACK_PAGE_WIDTH_PT = 612;
const FALLBACK_PAGE_HEIGHT_PT = 792;
const MAX_RANGE_TOKENS = 128;

export interface PrintPixelBudgetOptions {
  /** Total pixel ceiling across all selected pages. Default: 64,000,000. */
  maxTotalPixels?: number;
  /** Per-page pixel ceiling. Default: 16,000,000. */
  maxPagePixels?: number;
  /**
   * Lowest automatic scale before capping page count, limited to the requested scale.
   * Default: 0.25.
   */
  minScale?: number;
}

export interface ResolvedPrintPixelBudget {
  maxTotalPixels: number;
  maxPagePixels: number;
  minScale: number;
}

export interface PrintPixelEstimate {
  totalPages: number;
  selectedPages: number;
  requestedScale: number;
  estimatedTotalPixels: number;
  estimatedMaxPagePixels: number;
  maxTotalPixels: number;
  maxPagePixels: number;
  minScale: number;
  exceedsBudget: boolean;
  recommendedScale: number;
  canFitByDownscale: boolean;
  maxPagesAtMinScale: number;
  suggestedRangeAtRequestedScale: string;
}

export type PrintPageRangeParseResult =
  { pageIndices: number[] } | { error: "empty" | "syntax" | "outOfRange" };

function positiveFinite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function resolvePrintPixelBudget(
  options?: PrintPixelBudgetOptions,
  requestedScale = 1,
): ResolvedPrintPixelBudget {
  const maxTotalPixels = Math.max(
    1,
    Math.floor(positiveFinite(options?.maxTotalPixels, DEFAULT_PRINT_MAX_TOTAL_PIXELS)),
  );
  const rawMaxPage = Math.max(
    1,
    Math.floor(positiveFinite(options?.maxPagePixels, DEFAULT_PRINT_MAX_PAGE_PIXELS)),
  );
  const maxPagePixels = Math.min(rawMaxPage, maxTotalPixels);
  const minScale = Math.min(
    1,
    positiveFinite(options?.minScale, DEFAULT_PRINT_MIN_SCALE),
    positiveFinite(requestedScale, 1),
  );
  return { maxTotalPixels, maxPagePixels, minScale };
}

function pageBaseDimensions(page: PageInfo | undefined, rotation: Rotation): [number, number] {
  const rawW =
    page && Number.isFinite(page.width) && page.width > 0 ? page.width : FALLBACK_PAGE_WIDTH_PT;
  const rawH =
    page && Number.isFinite(page.height) && page.height > 0 ? page.height : FALLBACK_PAGE_HEIGHT_PT;
  return rotation === 90 || rotation === 270 ? [rawH, rawW] : [rawW, rawH];
}

export function estimatePagePixels(
  page: PageInfo | undefined,
  scale: number,
  rotation: Rotation,
): number {
  const safeScale = positiveFinite(scale, 1);
  const [w, h] = pageBaseDimensions(page, rotation);
  const pxW = Math.max(1, Math.ceil(w * safeScale));
  const pxH = Math.max(1, Math.ceil(h * safeScale));
  return pxW * pxH;
}

function measureSelectionPixels(
  pages: readonly PageInfo[] | undefined,
  pageIndices: readonly number[],
  scale: number,
  rotation: Rotation,
): { total: number; maxPage: number } {
  let total = 0;
  let maxPage = 0;
  for (const idx of pageIndices) {
    const px = estimatePagePixels(pages?.[idx], scale, rotation);
    total += px;
    if (px > maxPage) maxPage = px;
  }
  return { total, maxPage };
}

function roundDownScale(scale: number): number {
  return Math.floor(scale * 100) / 100;
}

function countFittingPrefix(
  pages: readonly PageInfo[] | undefined,
  pageIndices: readonly number[],
  scale: number,
  rotation: Rotation,
  budget: ResolvedPrintPixelBudget,
): number {
  let total = 0;
  let count = 0;
  for (const idx of pageIndices) {
    const px = estimatePagePixels(pages?.[idx], scale, rotation);
    if (px > budget.maxPagePixels || total + px > budget.maxTotalPixels) break;
    total += px;
    count++;
  }
  return count;
}

function suggestFittingPages(
  pages: readonly PageInfo[] | undefined,
  pageIndices: readonly number[],
  scale: number,
  rotation: Rotation,
  budget: ResolvedPrintPixelBudget,
): number[] {
  const fitting: number[] = [];
  let total = 0;
  let ranges = 0;
  for (const index of pageIndices) {
    const pixels = estimatePagePixels(pages?.[index], scale, rotation);
    if (pixels > budget.maxPagePixels || total + pixels > budget.maxTotalPixels) continue;
    if (fitting.at(-1) !== index - 1) ranges++;
    if (ranges > MAX_RANGE_TOKENS) break;
    fitting.push(index);
    total += pixels;
  }
  return fitting;
}

function computeRecommendedScale(
  pages: readonly PageInfo[] | undefined,
  pageIndices: readonly number[],
  requestedScale: number,
  rotation: Rotation,
  budget: ResolvedPrintPixelBudget,
  measured: { total: number; maxPage: number },
): number {
  const totalFactor =
    measured.total > budget.maxTotalPixels ? Math.sqrt(budget.maxTotalPixels / measured.total) : 1;
  const pageFactor =
    measured.maxPage > budget.maxPagePixels
      ? Math.sqrt(budget.maxPagePixels / measured.maxPage)
      : 1;
  let candidate = Math.min(
    requestedScale,
    roundDownScale(requestedScale * Math.min(totalFactor, pageFactor)),
  );
  while (candidate > budget.minScale) {
    const check = measureSelectionPixels(pages, pageIndices, candidate, rotation);
    if (check.total <= budget.maxTotalPixels && check.maxPage <= budget.maxPagePixels) {
      return candidate;
    }
    candidate = roundDownScale(candidate - 0.01);
  }
  return Math.max(budget.minScale, candidate);
}

export function formatPageRangeSummary(pageIndices: readonly number[]): string {
  if (pageIndices.length === 0) return "";
  const parts: string[] = [];
  let start = pageIndices[0] + 1;
  let end = start;
  for (let i = 1; i < pageIndices.length; i++) {
    const num = pageIndices[i] + 1;
    if (num === end + 1) {
      end = num;
    } else {
      parts.push(start === end ? String(start) : `${start}-${end}`);
      start = num;
      end = num;
    }
  }
  parts.push(start === end ? String(start) : `${start}-${end}`);
  return parts.join(", ");
}

export function estimatePrintPixelUsage(
  pages: readonly PageInfo[] | undefined,
  pageCount: number,
  pageIndices: readonly number[],
  requestedScale: number,
  rotation: Rotation,
  options?: PrintPixelBudgetOptions,
): PrintPixelEstimate {
  const safeScale = positiveFinite(requestedScale, 1);
  const budget = resolvePrintPixelBudget(options, safeScale);
  const measured = measureSelectionPixels(pages, pageIndices, safeScale, rotation);
  const exceedsBudget =
    measured.total > budget.maxTotalPixels || measured.maxPage > budget.maxPagePixels;

  let recommendedScale = safeScale;
  let canFitByDownscale = !exceedsBudget;
  if (exceedsBudget && safeScale > budget.minScale) {
    recommendedScale = computeRecommendedScale(
      pages,
      pageIndices,
      safeScale,
      rotation,
      budget,
      measured,
    );
    const check = measureSelectionPixels(pages, pageIndices, recommendedScale, rotation);
    canFitByDownscale =
      check.total <= budget.maxTotalPixels && check.maxPage <= budget.maxPagePixels;
  }

  const maxPagesAtMinScale = countFittingPrefix(
    pages,
    pageIndices,
    budget.minScale,
    rotation,
    budget,
  );
  const suggested = suggestFittingPages(pages, pageIndices, safeScale, rotation, budget);

  return {
    totalPages: pageCount,
    selectedPages: pageIndices.length,
    requestedScale: safeScale,
    estimatedTotalPixels: measured.total,
    estimatedMaxPagePixels: measured.maxPage,
    maxTotalPixels: budget.maxTotalPixels,
    maxPagePixels: budget.maxPagePixels,
    minScale: budget.minScale,
    exceedsBudget,
    recommendedScale,
    canFitByDownscale,
    maxPagesAtMinScale,
    suggestedRangeAtRequestedScale: formatPageRangeSummary(suggested),
  };
}

export function selectPagesWithinBudget(
  pages: readonly PageInfo[] | undefined,
  pageIndices: readonly number[],
  scale: number,
  rotation: Rotation,
  options?: PrintPixelBudgetOptions,
): number[] {
  const budget = resolvePrintPixelBudget(options);
  const count = countFittingPrefix(pages, pageIndices, scale, rotation, budget);
  return pageIndices.slice(0, count);
}

function parseSingleRangeToken(
  token: string,
  totalPages: number,
): { values: number[] } | { error: "syntax" | "outOfRange" } {
  const singleMatch = /^(\d+)$/.exec(token);
  if (singleMatch) {
    const num = Number.parseInt(singleMatch[1], 10);
    if (!Number.isSafeInteger(num) || num < 1 || num > totalPages) {
      return { error: "outOfRange" };
    }
    return { values: [num - 1] };
  }
  const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(token);
  if (!rangeMatch) return { error: "syntax" };
  const start = Number.parseInt(rangeMatch[1], 10);
  const end = Number.parseInt(rangeMatch[2], 10);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    return { error: "syntax" };
  }
  if (start < 1 || end > totalPages) {
    return { error: "outOfRange" };
  }
  const values: number[] = [];
  for (let n = start; n <= end; n++) values.push(n - 1);
  return { values };
}

export function parsePrintPageRange(input: string, totalPages: number): PrintPageRangeParseResult {
  const trimmed = input.trim();
  if (!trimmed) return { error: "empty" };
  const tokens = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (tokens.length === 0 || tokens.length > MAX_RANGE_TOKENS) {
    return { error: "syntax" };
  }

  const seen = new Set<number>();
  const pageIndices: number[] = [];
  for (const token of tokens) {
    const parsed = parseSingleRangeToken(token, totalPages);
    if ("error" in parsed) return parsed;
    for (const idx of parsed.values) {
      if (!seen.has(idx)) {
        seen.add(idx);
        pageIndices.push(idx);
      }
    }
  }
  return pageIndices.length > 0 ? { pageIndices } : { error: "empty" };
}
