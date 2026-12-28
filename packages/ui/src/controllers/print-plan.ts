import {
  type DocumentInfo,
  type PageInfo,
  type Rotation,
  VellumError,
  type VellumLocale,
} from "@vellum/core";
import {
  formatMegapixels,
  formatPrintBudgetViolations,
  formatPrintTemplate,
  getPrintMessages,
} from "./print-messages.js";
import {
  estimatePrintPixelUsage,
  formatPageRangeSummary,
  type PrintPixelEstimate,
  parsePrintPageRange,
  resolvePrintPixelBudget,
  selectPagesWithinBudget,
} from "./print-pixel-budget.js";
import type { RenderPlan } from "./print-renderer.js";
import type { PrintBudgetDecision, PrintDocumentOptions } from "./print-types.js";

export function resolvePrintPageIndices(
  pageCount: number,
  selectedPages?: readonly number[],
  printPages?: DocumentInfo["printPages"],
): number[] {
  if (selectedPages === undefined) {
    return (
      printPages?.map((page) => page.pageIndex) ?? Array.from({ length: pageCount }, (_, i) => i)
    );
  }
  if (selectedPages.length === 0) {
    throw new Error("Print page selection cannot be empty.");
  }
  for (const idx of selectedPages) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= pageCount) {
      throw new Error(`Invalid print page index: ${idx} (valid range: 0..${pageCount - 1}).`);
    }
  }
  if (!printPages) return [...selectedPages];
  const byScreenPage = new Map<number, number[]>();
  for (const { sourcePageIndex, pageIndex } of printPages) {
    const indices = byScreenPage.get(sourcePageIndex);
    if (indices) indices.push(pageIndex);
    else byScreenPage.set(sourcePageIndex, [pageIndex]);
  }
  return [...new Set(selectedPages.flatMap((index) => byScreenPage.get(index) ?? []))];
}

export interface PrintRangeOptions {
  estimate: PrintPixelEstimate;
  pages: readonly PageInfo[] | undefined;
  allowedPageIndices?: readonly number[];
  rotation: Rotation;
  locale?: VellumLocale;
}

export function validateRangeInput(
  raw: string,
  opts: PrintRangeOptions,
): { pageIndices?: number[]; preview: string; error: string } {
  const ui = getPrintMessages(opts.locale);
  const { estimate } = opts;
  const parsed = parsePrintPageRange(raw, estimate.totalPages);
  if ("error" in parsed) {
    const error =
      parsed.error === "empty"
        ? ui.budgetRangeEmpty
        : parsed.error === "syntax"
          ? ui.budgetRangeSyntax
          : formatPrintTemplate(ui.budgetRangeOutOfRange, { total: estimate.totalPages });
    return { preview: "", error };
  }
  if (
    opts.allowedPageIndices &&
    parsed.pageIndices.some((i) => !opts.allowedPageIndices?.includes(i))
  ) {
    return {
      preview: "",
      error: formatPrintTemplate(ui.budgetRangeOutsideSelection, {
        selected: formatPageRangeSummary(opts.allowedPageIndices),
      }),
    };
  }
  const rangeEstimate = estimatePrintPixelUsage(
    opts.pages,
    estimate.totalPages,
    parsed.pageIndices,
    estimate.requestedScale,
    opts.rotation,
    {
      maxTotalPixels: estimate.maxTotalPixels,
      maxPagePixels: estimate.maxPagePixels,
      minScale: estimate.minScale,
    },
  );
  const preview = formatPrintTemplate(ui.budgetRangePreview, {
    pages: parsed.pageIndices.length,
    estimated: formatMegapixels(rangeEstimate.estimatedTotalPixels),
    limit: formatMegapixels(estimate.maxTotalPixels),
  });
  if (rangeEstimate.exceedsBudget) {
    return {
      preview,
      error: formatPrintTemplate(ui.budgetRangeExceedsBudget, {
        violations: formatPrintBudgetViolations(rangeEstimate, ui),
      }),
    };
  }
  return { pageIndices: parsed.pageIndices, preview, error: "" };
}

function resolveRangePlan(
  pages: readonly PageInfo[] | undefined,
  pageCount: number,
  pageIndices: number[],
  requestedScale: number,
  rotation: Rotation,
  budget: ReturnType<typeof resolvePrintPixelBudget>,
  decision: PrintBudgetDecision | undefined,
): RenderPlan {
  const nextPages = resolvePrintPageIndices(pageCount, decision?.pageIndices ?? pageIndices);
  const nextScale =
    decision?.scale && decision.scale > 0
      ? Math.min(decision.scale, requestedScale)
      : requestedScale;
  const rangeEstimate = estimatePrintPixelUsage(
    pages,
    pageCount,
    nextPages,
    nextScale,
    rotation,
    budget,
  );
  if (!rangeEstimate.exceedsBudget) {
    return { pageIndices: nextPages, appliedScale: nextScale, partialReason: "page-range" };
  }
  const safeScale = rangeEstimate.canFitByDownscale
    ? rangeEstimate.recommendedScale
    : budget.minScale;
  const capped = selectPagesWithinBudget(pages, nextPages, safeScale, rotation, budget);
  return {
    pageIndices: capped,
    appliedScale: safeScale,
    partialReason: capped.length < nextPages.length ? "pixel-budget" : "page-range",
  };
}

function resolveDownscalePlan(
  pages: readonly PageInfo[] | undefined,
  pageCount: number,
  pageIndices: number[],
  requestedScale: number,
  rotation: Rotation,
  budget: ReturnType<typeof resolvePrintPixelBudget>,
  estimate: PrintPixelEstimate,
  decision: PrintBudgetDecision | undefined,
): RenderPlan {
  const targetScale =
    decision?.scale && decision.scale > 0 && decision.scale <= requestedScale
      ? decision.scale
      : estimate.recommendedScale;
  const check = estimatePrintPixelUsage(
    pages,
    pageCount,
    pageIndices,
    targetScale,
    rotation,
    budget,
  );
  if (!check.exceedsBudget) {
    return {
      pageIndices,
      appliedScale: targetScale,
      partialReason: pageIndices.length < pageCount ? "page-range" : null,
    };
  }
  const safeScale = Math.max(budget.minScale, targetScale);
  const capped = selectPagesWithinBudget(pages, pageIndices, safeScale, rotation, budget);
  return {
    pageIndices: capped,
    appliedScale: safeScale,
    partialReason: capped.length < pageCount ? "pixel-budget" : null,
  };
}

export function resolveBudgetPlan(
  pages: readonly PageInfo[] | undefined,
  pageCount: number,
  pageIndices: number[],
  requestedScale: number,
  rotation: Rotation,
  estimate: PrintPixelEstimate,
  decision: PrintBudgetDecision | undefined,
  options?: PrintDocumentOptions,
): RenderPlan | null {
  const budget = resolvePrintPixelBudget(options?.pixelBudget);
  const mode = decision?.strategy ?? options?.budgetOverflowMode ?? "downscale";
  if (mode === "cancel") return null;

  if (mode === "error") {
    const msg = getPrintMessages(options?.locale);
    throw new VellumError(
      "RENDER_FAILED",
      formatPrintTemplate(msg.budgetExceededError, {
        violations: formatPrintBudgetViolations(estimate, msg),
      }),
      {
        details: {
          estimatedPixels: estimate.estimatedTotalPixels,
          maxTotalPixels: estimate.maxTotalPixels,
          maxPagePixels: estimate.maxPagePixels,
          estimatedMaxPagePixels: estimate.estimatedMaxPagePixels,
        },
      },
    );
  }
  if (mode === "range") {
    return resolveRangePlan(
      pages,
      pageCount,
      pageIndices,
      requestedScale,
      rotation,
      budget,
      decision,
    );
  }
  if (mode === "cap-pages") {
    const capped = selectPagesWithinBudget(pages, pageIndices, requestedScale, rotation, budget);
    return {
      pageIndices: capped,
      appliedScale: requestedScale,
      partialReason: capped.length < pageCount ? "pixel-budget" : null,
    };
  }
  return resolveDownscalePlan(
    pages,
    pageCount,
    pageIndices,
    requestedScale,
    rotation,
    budget,
    estimate,
    decision,
  );
}
