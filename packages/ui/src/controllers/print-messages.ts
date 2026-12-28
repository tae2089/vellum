import type { VellumLocale } from "@vellum/core";

export interface PrintUiMessages {
  budgetDialogTitle: string;
  budgetDialogSummary: string;
  budgetOptionDownscale: string;
  budgetOptionDownscaleHint: string;
  budgetOptionDownscaleUnavailable: string;
  budgetOptionRange: string;
  budgetRangeLabel: string;
  budgetRangePlaceholder: string;
  budgetRangeSuggested: string;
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
    "선택한 {pages}쪽(배율 {scale}x)의 예상 픽셀 수는 {estimated}MP로, 상한({limit}MP)을 초과합니다. 인쇄 방식을 선택하세요.",
  budgetOptionDownscale: "배율을 {scale}x로 낮춰 전체 {pages}쪽 인쇄",
  budgetOptionDownscaleHint: "예상 픽셀 수: {estimated}MP (상한 {limit}MP 이하)",
  budgetOptionDownscaleUnavailable:
    "최소 배율({minScale}x)로 낮춰도 상한({limit}MP)을 초과합니다. 아래에서 쪽 범위를 선택하세요.",
  budgetOptionRange: "일부 쪽 범위만 선택해 인쇄",
  budgetRangeLabel: "인쇄할 쪽 범위 (1–{total})",
  budgetRangePlaceholder: "예: {suggested}",
  budgetRangeSuggested: "권장 범위(배율 {scale}x): {suggested}",
  budgetRangePreview: "선택한 {pages}쪽 예상 픽셀 수: {estimated}MP / {limit}MP",
  budgetRangeEmpty: "인쇄할 쪽 범위를 입력하세요.",
  budgetRangeSyntax: "유효한 범위 형식(예: 1-3, 5)으로 입력하세요.",
  budgetRangeOutOfRange: "쪽 번호는 1에서 {total} 사이여야 합니다.",
  budgetRangeOutsideSelection: "선택한 화면 쪽의 인쇄 범위({selected})에서 번호를 입력하세요.",
  budgetRangeExceedsBudget:
    "선택한 범위({estimated}MP)가 여전히 상한({limit}MP)을 초과합니다. 범위를 더 줄이세요.",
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
  budgetExceededError:
    "인쇄 예상 픽셀 수({estimated}MP)가 상한({limit}MP)을 초과했습니다. 배율을 낮추거나 쪽 범위를 선택하세요.",
  dismissNotice: "닫기",
  canvasExportFailed: "인쇄용 페이지 이미지를 생성하지 못했습니다.",
};

export const printEnMessages: PrintUiMessages = {
  budgetDialogTitle: "Print pixel budget exceeded",
  budgetDialogSummary:
    "The selected {pages} pages at {scale}x require about {estimated}MP, exceeding the {limit}MP budget. Choose how to proceed.",
  budgetOptionDownscale: "Downscale to {scale}x and print all {pages} pages",
  budgetOptionDownscaleHint: "Estimated: {estimated}MP (within {limit}MP budget)",
  budgetOptionDownscaleUnavailable:
    "Even at minimum scale ({minScale}x), all pages exceed the {limit}MP budget. Select a smaller page range below.",
  budgetOptionRange: "Select a page range to print",
  budgetRangeLabel: "Page range (1–{total})",
  budgetRangePlaceholder: "e.g. {suggested}",
  budgetRangeSuggested: "Suggested range at {scale}x: {suggested}",
  budgetRangePreview: "Selected {pages} page(s): {estimated}MP / {limit}MP",
  budgetRangeEmpty: "Enter a page range to print.",
  budgetRangeSyntax: "Use a valid range format (for example: 1-3, 5).",
  budgetRangeOutOfRange: "Page numbers must be between 1 and {total}.",
  budgetRangeOutsideSelection: "Choose print pages within the screen selection ({selected}).",
  budgetRangeExceedsBudget:
    "Selected range ({estimated}MP) still exceeds the {limit}MP budget. Choose fewer pages.",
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
  budgetExceededError:
    "Estimated print size ({estimated}MP) exceeds the {limit}MP budget. Reduce scale or choose a page range.",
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
