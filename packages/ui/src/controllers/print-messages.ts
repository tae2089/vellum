import type { VellumLocale } from "@vellum/core";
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

export const printKoMessages: PrintUiMessages = {
  budgetDialogTitle: "인쇄 메모리 상한 초과",
  budgetDialogSummary:
    "선택한 {pages}쪽(배율 {scale}x)이 인쇄 상한을 초과합니다. {violations} 인쇄 방식을 선택하세요.",
  budgetTotalViolation: "전체 {estimated}MP가 전체 상한({limit}MP)을 초과합니다.",
  budgetPageViolation: "가장 큰 쪽의 {estimated}MP가 한 쪽 상한({limit}MP)을 초과합니다.",
  budgetOptionDownscale: "배율을 {scale}x로 낮춰 전체 {pages}쪽 인쇄",
  budgetOptionDownscaleHint:
    "예상 픽셀 수: 전체 {estimated}MP / {limit}MP, 가장 큰 쪽 {page}MP / {pageLimit}MP",
  budgetOptionDownscaleUnavailable:
    "최소 배율({minScale}x)로 낮춰도 선택한 쪽이 상한을 초과합니다. 다른 범위를 선택하세요.",
  budgetOptionRange: "일부 쪽 범위만 선택해 인쇄",
  budgetRangeLabel: "인쇄할 쪽 범위 (1–{total})",
  budgetRangePlaceholder: "예: 1-3, 5",
  budgetRangeSuggested: "권장 범위(배율 {scale}x): {suggested}",
  budgetRangeNoSuggestion: "배율 {scale}x로 인쇄할 수 있는 쪽이 없습니다.",
  budgetRangePreview: "선택한 {pages}쪽 예상 픽셀 수: {estimated}MP / {limit}MP",
  budgetRangeEmpty: "인쇄할 쪽 범위를 입력하세요.",
  budgetRangeSyntax: "유효한 범위 형식(예: 1-3, 5)으로 입력하세요.",
  budgetRangeOutOfRange: "쪽 번호는 1에서 {total} 사이여야 합니다.",
  budgetRangeOutsideSelection: "선택한 화면 쪽의 인쇄 범위({selected})에서 번호를 입력하세요.",
  budgetRangeExceedsBudget: "{violations} 인쇄 범위를 바꾸세요.",
  budgetActionPrint: "인쇄 시작",
  budgetActionCancel: "취소",
  budgetEscapeHint: "Esc 키를 누르면 인쇄 준비를 취소합니다.",
  progressTitle: "인쇄 준비 중",
  progressStatus: "{done} / {total}쪽 렌더링 중...",
  progressCancel: "인쇄 취소",
  partialRangeNotice: "전체 {total}쪽 중 {printed}쪽({range})만 인쇄했습니다.",
  partialBudgetNotice:
    "인쇄 메모리 상한({limit}MP)을 초과하여 전체 {total}쪽 중 {printed}쪽({range})만 인쇄했습니다.",
  scaleReducedSuffix: " (배율 {requested}x → {applied}x 자동 축소)",
  cancelledNotice: "인쇄 준비가 취소되어 임시 인쇄 이미지를 모두 해제했습니다.",
  budgetExceededError: "{violations} 배율을 낮추거나 쪽 범위를 선택하세요.",
  dismissNotice: "닫기",
  canvasExportFailed: "인쇄용 페이지 이미지를 생성하지 못했습니다.",
};

export const printEnMessages: PrintUiMessages = {
  budgetDialogTitle: "Print pixel budget exceeded",
  budgetDialogSummary:
    "The selected {pages} page(s) at {scale}x exceed a print limit. {violations} Choose how to proceed.",
  budgetTotalViolation: "The total of {estimated}MP exceeds the {limit}MP job limit.",
  budgetPageViolation:
    "The largest page needs {estimated}MP, exceeding the {limit}MP per-page limit.",
  budgetOptionDownscale: "Downscale to {scale}x and print all {pages} pages",
  budgetOptionDownscaleHint:
    "Estimated total: {estimated}MP / {limit}MP; largest page: {page}MP / {pageLimit}MP",
  budgetOptionDownscaleUnavailable:
    "Even at minimum scale ({minScale}x), the selected pages exceed a limit. Choose another page range.",
  budgetOptionRange: "Select a page range to print",
  budgetRangeLabel: "Page range (1–{total})",
  budgetRangePlaceholder: "e.g. 1-3, 5",
  budgetRangeSuggested: "Suggested range at {scale}x: {suggested}",
  budgetRangeNoSuggestion: "No page fits at {scale}x.",
  budgetRangePreview: "Selected {pages} page(s): {estimated}MP / {limit}MP",
  budgetRangeEmpty: "Enter a page range to print.",
  budgetRangeSyntax: "Use a valid range format (for example: 1-3, 5).",
  budgetRangeOutOfRange: "Page numbers must be between 1 and {total}.",
  budgetRangeOutsideSelection: "Choose print pages within the screen selection ({selected}).",
  budgetRangeExceedsBudget: "{violations} Choose a different page range.",
  budgetActionPrint: "Start print",
  budgetActionCancel: "Cancel",
  budgetEscapeHint: "Press Escape to cancel print preparation.",
  progressTitle: "Preparing print",
  progressStatus: "Rendering page {done} of {total}...",
  progressCancel: "Cancel print",
  partialRangeNotice: "Printed {printed} of {total} pages (pages {range}).",
  partialBudgetNotice:
    "Printed {printed} of {total} pages (pages {range}) due to the {limit}MP print pixel budget.",
  scaleReducedSuffix: " (scale reduced {requested}x → {applied}x)",
  cancelledNotice: "Print preparation cancelled and temporary print images were released.",
  budgetExceededError: "{violations} Reduce scale or choose a page range.",
  dismissNotice: "Dismiss",
  canvasExportFailed: "Failed to encode print page image.",
};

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
