import { getMessages, type VellumLocale, type VellumUiMessages } from "@vellum-sdk/core";
import type { PrintPixelEstimate } from "./print-pixel-budget.js";

export interface PrintUiMessages {
  budgetDialogTitle: string;
  budgetDialogSummary: string;
  budgetTotalViolation: string;
  budgetPageViolation: string;
  budgetOptionDownscale: string;
  budgetOptionDownscaleHint: string;
  budgetOptionDownscaleUnavailable: string;
  budgetOptionRange: string;
  budgetRangeLabel: string;
  budgetRangePlaceholder: string;
  budgetRangeSuggested: string;
  budgetRangeNoSuggestion: string;
  budgetRangePreview: string;
  budgetRangeEmpty: string;
  budgetRangeSyntax: string;
  budgetRangeOutOfRange: string;
  budgetRangeOutsideSelection: string;
  budgetRangeExceedsBudget: string;
  budgetActionPrint: string;
  budgetActionCancel: string;
  budgetEscapeHint: string;
  progressTitle: string;
  progressStatus: string;
  progressCancel: string;
  partialRangeNotice: string;
  partialBudgetNotice: string;
  scaleReducedSuffix: string;
  cancelledNotice: string;
  budgetExceededError: string;
  dismissNotice: string;
  canvasExportFailed: string;
}

const PRINT_KEY_MAP = [
  ["budgetDialogTitle", "printBudgetDialogTitle"],
  ["budgetDialogSummary", "printBudgetDialogSummary"],
  ["budgetTotalViolation", "printBudgetTotalViolation"],
  ["budgetPageViolation", "printBudgetPageViolation"],
  ["budgetOptionDownscale", "printBudgetOptionDownscale"],
  ["budgetOptionDownscaleHint", "printBudgetOptionDownscaleHint"],
  ["budgetOptionDownscaleUnavailable", "printBudgetOptionDownscaleUnavailable"],
  ["budgetOptionRange", "printBudgetOptionRange"],
  ["budgetRangeLabel", "printBudgetRangeLabel"],
  ["budgetRangePlaceholder", "printBudgetRangePlaceholder"],
  ["budgetRangeSuggested", "printBudgetRangeSuggested"],
  ["budgetRangeNoSuggestion", "printBudgetRangeNoSuggestion"],
  ["budgetRangePreview", "printBudgetRangePreview"],
  ["budgetRangeEmpty", "printBudgetRangeEmpty"],
  ["budgetRangeSyntax", "printBudgetRangeSyntax"],
  ["budgetRangeOutOfRange", "printBudgetRangeOutOfRange"],
  ["budgetRangeOutsideSelection", "printBudgetRangeOutsideSelection"],
  ["budgetRangeExceedsBudget", "printBudgetRangeExceedsBudget"],
  ["budgetActionPrint", "printBudgetActionPrint"],
  ["budgetActionCancel", "printBudgetActionCancel"],
  ["budgetEscapeHint", "printBudgetEscapeHint"],
  ["progressTitle", "printProgressTitle"],
  ["progressStatus", "printProgressStatus"],
  ["progressCancel", "printProgressCancel"],
  ["partialRangeNotice", "printPartialRangeNotice"],
  ["partialBudgetNotice", "printPartialBudgetNotice"],
  ["scaleReducedSuffix", "printScaleReducedSuffix"],
  ["cancelledNotice", "printCancelledNotice"],
  ["budgetExceededError", "printBudgetExceededError"],
  ["dismissNotice", "printDismissNotice"],
  ["canvasExportFailed", "printCanvasExportFailed"],
] as const;

function toPrintMessages(ui: VellumUiMessages): PrintUiMessages {
  const out = {} as Record<keyof PrintUiMessages, string>;
  for (const [target, source] of PRINT_KEY_MAP) {
    out[target] = ui[source] ?? "";
  }
  return out;
}

export const printKoMessages: PrintUiMessages = toPrintMessages(getMessages("ko").ui);
export const printEnMessages: PrintUiMessages = toPrintMessages(getMessages("en").ui);

export function getPrintMessages(locale?: VellumLocale): PrintUiMessages {
  return locale === "ko" ? printKoMessages : printEnMessages;
}

export function formatPrintTemplate(
  template: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(values, key) ? String(values[key]) : match,
  );
}

function budgetViolation(template: string, estimated: number, limit: number): string {
  const estimatedMP = formatMegapixels(estimated);
  const limitMP = formatMegapixels(limit);
  if (estimatedMP !== limitMP) {
    return formatPrintTemplate(template, { estimated: estimatedMP, limit: limitMP });
  }
  // Retain enough precision to distinguish two pixel counts that round to the same MP.
  return formatPrintTemplate(template, { estimated: estimated / 1e6, limit: limit / 1e6 });
}

export function formatPrintBudgetViolations(
  estimate: PrintPixelEstimate,
  ui: PrintUiMessages,
): string {
  const issues: string[] = [];
  if (estimate.estimatedMaxPagePixels > estimate.maxPagePixels) {
    issues.push(
      budgetViolation(
        ui.budgetPageViolation,
        estimate.estimatedMaxPagePixels,
        estimate.maxPagePixels,
      ),
    );
  }
  if (estimate.estimatedTotalPixels > estimate.maxTotalPixels) {
    issues.push(
      budgetViolation(
        ui.budgetTotalViolation,
        estimate.estimatedTotalPixels,
        estimate.maxTotalPixels,
      ),
    );
  }
  return issues.join(" ");
}

export function formatMegapixels(pixels: number): string {
  const mp = pixels / 1_000_000;
  if (mp >= 10) return mp.toFixed(1);
  if (mp >= 1) return mp.toFixed(2);
  return mp.toFixed(3);
}

export function formatPrintScale(scale: number): string {
  const fixed = scale.toFixed(2);
  return fixed.replace(/\.?0+$/, "") || "0";
}
