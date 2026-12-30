/** Consolidated print pixel-budget and progress UI copy (#4076). */
export interface PrintBundleUiMessages {
  printBudgetDialogTitle?: string;
  printBudgetDialogSummary?: string;
  printBudgetTotalViolation?: string;
  printBudgetPageViolation?: string;
  printBudgetOptionDownscale?: string;
  printBudgetOptionDownscaleHint?: string;
  printBudgetOptionDownscaleUnavailable?: string;
  printBudgetOptionRange?: string;
  printBudgetRangeLabel?: string;
  printBudgetRangePlaceholder?: string;
  printBudgetRangeSuggested?: string;
  printBudgetRangeNoSuggestion?: string;
  printBudgetRangePreview?: string;
  printBudgetRangeEmpty?: string;
  printBudgetRangeSyntax?: string;
  printBudgetRangeOutOfRange?: string;
  printBudgetRangeOutsideSelection?: string;
  printBudgetRangeExceedsBudget?: string;
  printBudgetActionPrint?: string;
  printBudgetActionCancel?: string;
  printBudgetEscapeHint?: string;
  printProgressTitle?: string;
  printProgressStatus?: string;
  printProgressCancel?: string;
  printPartialRangeNotice?: string;
  printPartialBudgetNotice?: string;
  printScaleReducedSuffix?: string;
  printCancelledNotice?: string;
  printBudgetExceededError?: string;
  printDismissNotice?: string;
  printCanvasExportFailed?: string;
}

export const printKoUi: Required<PrintBundleUiMessages> = {
  printBudgetDialogTitle: "인쇄 메모리 상한 초과",
  printBudgetDialogSummary:
    "선택한 {pages}쪽(배율 {scale}x)이 인쇄 상한을 초과합니다. {violations} 인쇄 방식을 선택하세요.",
  printBudgetTotalViolation: "전체 {estimated}MP가 전체 상한({limit}MP)을 초과합니다.",
  printBudgetPageViolation: "가장 큰 쪽의 {estimated}MP가 한 쪽 상한({limit}MP)을 초과합니다.",
  printBudgetOptionDownscale: "배율을 {scale}x로 낮춰 전체 {pages}쪽 인쇄",
  printBudgetOptionDownscaleHint:
    "예상 픽셀 수: 전체 {estimated}MP / {limit}MP, 가장 큰 쪽 {page}MP / {pageLimit}MP",
  printBudgetOptionDownscaleUnavailable:
    "최소 배율({minScale}x)로 낮춰도 선택한 쪽이 상한을 초과합니다. 다른 범위를 선택하세요.",
  printBudgetOptionRange: "일부 쪽 범위만 선택해 인쇄",
  printBudgetRangeLabel: "인쇄할 쪽 범위 (1–{total})",
  printBudgetRangePlaceholder: "예: 1-3, 5",
  printBudgetRangeSuggested: "권장 범위(배율 {scale}x): {suggested}",
  printBudgetRangeNoSuggestion: "배율 {scale}x로 인쇄할 수 있는 쪽이 없습니다.",
  printBudgetRangePreview: "선택한 {pages}쪽 예상 픽셀 수: {estimated}MP / {limit}MP",
  printBudgetRangeEmpty: "인쇄할 쪽 범위를 입력하세요.",
  printBudgetRangeSyntax: "유효한 범위 형식(예: 1-3, 5)으로 입력하세요.",
  printBudgetRangeOutOfRange: "쪽 번호는 1에서 {total} 사이여야 합니다.",
  printBudgetRangeOutsideSelection: "선택한 화면 쪽의 인쇄 범위({selected})에서 번호를 입력하세요.",
  printBudgetRangeExceedsBudget: "{violations} 인쇄 범위를 바꾸세요.",
  printBudgetActionPrint: "인쇄 시작",
  printBudgetActionCancel: "취소",
  printBudgetEscapeHint: "Esc 키를 누르면 인쇄 준비를 취소합니다.",
  printProgressTitle: "인쇄 준비 중",
  printProgressStatus: "{done} / {total}쪽 렌더링 중...",
  printProgressCancel: "인쇄 취소",
  printPartialRangeNotice: "전체 {total}쪽 중 {printed}쪽({range})만 인쇄했습니다.",
  printPartialBudgetNotice:
    "인쇄 메모리 상한({limit}MP)을 초과하여 전체 {total}쪽 중 {printed}쪽({range})만 인쇄했습니다.",
  printScaleReducedSuffix: " (배율 {requested}x → {applied}x 자동 축소)",
  printCancelledNotice: "인쇄 준비가 취소되어 임시 인쇄 이미지를 모두 해제했습니다.",
  printBudgetExceededError: "{violations} 배율을 낮추거나 쪽 범위를 선택하세요.",
  printDismissNotice: "닫기",
  printCanvasExportFailed: "인쇄용 페이지 이미지를 생성하지 못했습니다.",
};

export const printEnUi: Required<PrintBundleUiMessages> = {
  printBudgetDialogTitle: "Print pixel budget exceeded",
  printBudgetDialogSummary:
    "The selected {pages} page(s) at {scale}x exceed a print limit. {violations} Choose how to proceed.",
  printBudgetTotalViolation: "The total of {estimated}MP exceeds the {limit}MP job limit.",
  printBudgetPageViolation:
    "The largest page needs {estimated}MP, exceeding the {limit}MP per-page limit.",
  printBudgetOptionDownscale: "Downscale to {scale}x and print all {pages} pages",
  printBudgetOptionDownscaleHint:
    "Estimated total: {estimated}MP / {limit}MP; largest page: {page}MP / {pageLimit}MP",
  printBudgetOptionDownscaleUnavailable:
    "Even at minimum scale ({minScale}x), the selected pages exceed a limit. Choose another page range.",
  printBudgetOptionRange: "Select a page range to print",
  printBudgetRangeLabel: "Page range (1–{total})",
  printBudgetRangePlaceholder: "e.g. 1-3, 5",
  printBudgetRangeSuggested: "Suggested range at {scale}x: {suggested}",
  printBudgetRangeNoSuggestion: "No page fits at {scale}x.",
  printBudgetRangePreview: "Selected {pages} page(s): {estimated}MP / {limit}MP",
  printBudgetRangeEmpty: "Enter a page range to print.",
  printBudgetRangeSyntax: "Use a valid range format (for example: 1-3, 5).",
  printBudgetRangeOutOfRange: "Page numbers must be between 1 and {total}.",
  printBudgetRangeOutsideSelection: "Choose print pages within the screen selection ({selected}).",
  printBudgetRangeExceedsBudget: "{violations} Choose a different page range.",
  printBudgetActionPrint: "Start print",
  printBudgetActionCancel: "Cancel",
  printBudgetEscapeHint: "Press Escape to cancel print preparation.",
  printProgressTitle: "Preparing print",
  printProgressStatus: "Rendering page {done} of {total}...",
  printProgressCancel: "Cancel print",
  printPartialRangeNotice: "Printed {printed} of {total} pages (pages {range}).",
  printPartialBudgetNotice:
    "Printed {printed} of {total} pages (pages {range}) due to the {limit}MP print pixel budget.",
  printScaleReducedSuffix: " (scale reduced {requested}x → {applied}x)",
  printCancelledNotice: "Print preparation cancelled and temporary print images were released.",
  printBudgetExceededError: "{violations} Reduce scale or choose a page range.",
  printDismissNotice: "Dismiss",
  printCanvasExportFailed: "Failed to encode print page image.",
};
