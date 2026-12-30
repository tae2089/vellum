export interface FormBuilderUiMessages {
  formBuilderFieldList: string;
  formBuilderPageFull: string;
  formFieldTypeText: string;
  formFieldTypeCheckbox: string;
  formFieldTypeRadio: string;
  formFieldTypeSelect: string;
  formFieldTypeSignature: string;
  formBuilderOptionSyntax?: string;
  deleteFieldConfirmTitle: string;
  /** {page} is the 1-based page number and {type} is the localized field type (no field values). */
  deleteFieldConfirmMessage: string;
  importFormJson: string;
  importFormConfirmTitle: string;
  /** Counts only: {added}, {changed}, {removed}, {total} (no field values or raw JSON). */
  importFormConfirmMessage: string;
  importFormApply: string;
  /** {count} is the validation issue count and {codes} are machine-readable codes only. */
  importFormValidationFailedMessage: string;
  importFormStaleNotice: string;
}

export const formBuilderKoUi: FormBuilderUiMessages = {
  formBuilderFieldList: "양식 필드 목록",
  formBuilderPageFull:
    "{page}쪽에 새 필드를 놓을 빈 공간이 없습니다. 기존 필드를 이동하거나 삭제한 뒤 다시 추가하세요.",
  formFieldTypeText: "텍스트",
  formFieldTypeCheckbox: "체크박스",
  formFieldTypeRadio: "라디오 버튼",
  formFieldTypeSelect: "선택 목록",
  formFieldTypeSignature: "서명",
  formBuilderOptionSyntax:
    '쉼표가 들어간 옵션은 큰따옴표로 감싸고, 옵션 안의 큰따옴표는 \\"로 입력하세요.',
  deleteFieldConfirmTitle: "필드 삭제 확인",
  deleteFieldConfirmMessage:
    "{page}쪽의 {type} 필드를 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.",
  importFormJson: "JSON 가져오기",
  importFormConfirmTitle: "양식 설계 가져오기 확인",
  importFormConfirmMessage:
    "현재 초안을 가져온 설계안으로 교체하시겠습니까? 추가 {added}건, 변경 {changed}건, 제거 {removed}건 (가져온 항목 총 {total}건).",
  importFormApply: "가져오기 적용",
  importFormValidationFailedMessage:
    "가져온 양식 설계안을 검증하지 못해 기존 초안을 유지했습니다 (오류 {count}건: {codes}).",
  importFormStaleNotice:
    "검토 중 현재 초안이 변경되어 가져오기를 적용하지 않았습니다. 변경 범위를 다시 확인해 주세요.",
};

export const formBuilderEnUi: FormBuilderUiMessages = {
  formBuilderFieldList: "Form field list",
  formBuilderPageFull:
    "No open space remains on page {page} for a new field. Move or delete an existing field and try again.",
  formFieldTypeText: "text",
  formFieldTypeCheckbox: "checkbox",
  formFieldTypeRadio: "radio",
  formFieldTypeSelect: "select",
  formFieldTypeSignature: "signature",
  formBuilderOptionSyntax:
    'Put options containing commas in double quotes. Escape a quote inside an option as \\".',
  deleteFieldConfirmTitle: "Confirm Field Deletion",
  deleteFieldConfirmMessage:
    "Delete the {type} field on page {page}? This action cannot be undone.",
  importFormJson: "Import JSON",
  importFormConfirmTitle: "Confirm Form Import",
  importFormConfirmMessage:
    "Replace the current draft with the imported form design? Added {added}, changed {changed}, removed {removed} ({total} incoming total).",
  importFormApply: "Apply Import",
  importFormValidationFailedMessage:
    "Import validation failed and the existing draft was kept ({count} issue(s): {codes}).",
  importFormStaleNotice:
    "The draft changed during review, so the import was not applied. Review the changes again before applying.",
};
