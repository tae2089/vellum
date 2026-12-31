export interface HwpEncryptionUiMessages {
  hwpEditorTitle?: string;
  hwpBold?: string;
  hwpItalic?: string;
  hwpUnderline?: string;
  hwpAlignCenter?: string;
  hwpInsertTable?: string;
  hwpInsertMemo?: string;
  hwpInsertParagraph?: string;
  hwpApplyText?: string;
  hwpTextApplied?: string;
  hwpSynced?: string;
  hwpSyncing?: string;
  hwpDirectEditTag?: string;
  hwpRulerToggle?: string;
  hwpRulerLabel?: string;
  hwpUnsavedTextWarning?: string;
  hwpParagraphEditorLabel?: string;
  hwpExportHwp?: string;
  hwpExportHwpx?: string;
  hwpExportHml?: string;
  hwpExportPdf?: string;
  hwpPasswordPlaceholder?: string;
  hwpContentLossWarning?: string;
  hwpContentLossNone?: string;
  hwpContentLossUnavailable?: string;
  hwpExportFormatLabel?: string;
  hwpPasswordConfirmPlaceholder?: string;
  hwpPasswordMismatchError?: string;
  hwpPasswordUnsupportedHml?: string;
  hwpExportEncryptedNotice?: string;
  hwpExportPlaintextNotice?: string;
  hwpExportFailedNotice?: string;
  modeEdit?: string;
  hwpEditTools?: string;
  hwpToolText?: string;
  hwpToolFormat?: string;
  hwpToolParagraph?: string;
  hwpToolTable?: string;
  hwpToolImage?: string;
  hwpToolMemo?: string;
  hwpToolExport?: string;
  hwpUnsavedBadge?: string;
  hwpParagraphLabel?: string;
  hwpDeleteParagraph?: string;
  hwpAlignLeft?: string;
  hwpAlignRight?: string;
  hwpAlignJustify?: string;
  hwpFontSize?: string;
  hwpTextColor?: string;
  hwpLineSpacing?: string;
  hwpSpaceBefore?: string;
  hwpSpaceAfter?: string;
  hwpInsertHere?: string;
  hwpDropParagraphHint?: string;
  hwpDragSpacingHint?: string;
  hwpTableRows?: string;
  hwpTableCols?: string;
  hwpDeleteRow?: string;
  hwpDeleteCol?: string;
  hwpSelectImage?: string;
  hwpImageWidth?: string;
  hwpImageHeight?: string;
  hwpImageAlt?: string;
  hwpInsertImage?: string;
  hwpMemoAuthor?: string;
  hwpMemoContent?: string;
  hwpMemoAdded?: string;
  hwpMemoEmptyError?: string;
  hwpMemoOverlapError?: string;
  hwpEditFailed?: string;
  hwpUndo?: string;
  hwpRedo?: string;
  hwpInsertRow?: string;
  hwpInsertCol?: string;
  hwpTableTarget?: string;
  hwpRowIndex?: string;
  hwpColIndex?: string;
  hwpPictureTarget?: string;
  hwpResizeImage?: string;
  hwpDeleteImage?: string;
  hwpImageResized?: string;
  hwpImageDeleted?: string;
  hwpMemoUpdated?: string;
  hwpMemoDeleted?: string;
  hwpMemoSave?: string;
  hwpMemoDelete?: string;
  hwpMemoListEmpty?: string;
  hwpExportAction?: string;
  hwpExportPdfNotice?: string;
}

export const hwpEncryptionKoUi: HwpEncryptionUiMessages = {
  hwpExportFormatLabel: "내보내기 형식",
  hwpPasswordConfirmPlaceholder: "비밀번호 확인",
  hwpPasswordMismatchError: "내보내기 비밀번호가 서로 일치하지 않습니다.",
  hwpPasswordUnsupportedHml:
    "HML 형식은 비밀번호 암호화를 지원하지 않습니다. 암호화가 필요하면 HWP 또는 HWPX를 선택하세요.",
  hwpExportEncryptedNotice: "비밀번호로 암호화되어 내보냈습니다.",
  hwpExportPlaintextNotice: "암호화 없이 내보냈습니다.",
  hwpExportFailedNotice: "내보내기에 실패했습니다. 보안을 위해 입력한 비밀번호를 지웠습니다.",
  modeEdit: "편집",
  hwpEditTools: "HWP 편집 도구",
  hwpToolText: "텍스트",
  hwpToolFormat: "서식",
  hwpToolParagraph: "문단",
  hwpToolTable: "표",
  hwpToolImage: "이미지",
  hwpToolMemo: "메모",
  hwpToolExport: "내보내기",
  hwpUnsavedBadge: "미적용 변경 있음",
  hwpParagraphLabel: "문단",
  hwpDeleteParagraph: "문단 삭제",
  hwpAlignLeft: "왼쪽 정렬",
  hwpAlignRight: "오른쪽 정렬",
  hwpAlignJustify: "양쪽 정렬",
  hwpFontSize: "글자 크기",
  hwpTextColor: "글자 색",
  hwpLineSpacing: "줄 간격",
  hwpSpaceBefore: "위 간격",
  hwpSpaceAfter: "아래 간격",
  hwpInsertHere: "여기에 문단 추가",
  hwpDropParagraphHint: "문서 위로 끌어다 놓아 문단 추가",
  hwpDragSpacingHint: "위아래로 끌어 문단 간격 조절",
  hwpTableRows: "행",
  hwpTableCols: "열",
  hwpDeleteRow: "행 삭제",
  hwpDeleteCol: "열 삭제",
  hwpSelectImage: "이미지 선택",
  hwpImageWidth: "너비",
  hwpImageHeight: "높이",
  hwpImageAlt: "설명",
  hwpInsertImage: "이미지 삽입",
  hwpMemoAuthor: "작성자",
  hwpMemoContent: "메모 내용",
  hwpMemoAdded: "메모를 추가했습니다.",
  hwpTextApplied: "텍스트를 적용했습니다.",
  hwpSynced: "자동 반영됨",
  hwpSyncing: "반영 중…",
  hwpDirectEditTag: "직접 입력",
  hwpRulerToggle: "눈금자",
  hwpRulerLabel: "문서 가로 눈금자",
  hwpMemoEmptyError: "메모 내용을 입력해 주세요.",
  hwpMemoOverlapError: "이 문단에는 이미 메모가 있습니다.",
  hwpEditFailed: "편집을 적용하지 못했습니다.",
  hwpUndo: "실행 취소",
  hwpRedo: "다시 실행",
  hwpInsertRow: "+행",
  hwpInsertCol: "+열",
  hwpTableTarget: "표",
  hwpRowIndex: "행 번호",
  hwpColIndex: "열 번호",
  hwpPictureTarget: "이미지",
  hwpResizeImage: "크기 적용",
  hwpDeleteImage: "이미지 삭제",
  hwpImageResized: "이미지 크기를 변경했습니다.",
  hwpImageDeleted: "이미지를 삭제했습니다.",
  hwpMemoUpdated: "메모를 수정했습니다.",
  hwpMemoDeleted: "메모를 삭제했습니다.",
  hwpMemoSave: "저장",
  hwpMemoDelete: "삭제",
  hwpMemoListEmpty: "등록된 메모가 없습니다.",
  hwpExportAction: "내보내기",
  hwpExportPdfNotice: "PDF로 변환해 내보냈습니다.",
};

export const hwpEncryptionEnUi: HwpEncryptionUiMessages = {
  hwpExportFormatLabel: "Export format",
  hwpPasswordConfirmPlaceholder: "Confirm export password",
  hwpPasswordMismatchError: "Export passwords do not match.",
  hwpPasswordUnsupportedHml:
    "HML does not support password encryption. Choose HWP or HWPX to encrypt.",
  hwpExportEncryptedNotice: "Exported with password encryption.",
  hwpExportPlaintextNotice: "Exported without encryption.",
  hwpExportFailedNotice: "Export failed. Password fields have been cleared for security.",
  modeEdit: "Edit",
  hwpEditTools: "HWP edit tools",
  hwpToolText: "Text",
  hwpToolFormat: "Format",
  hwpToolParagraph: "Paragraph",
  hwpToolTable: "Table",
  hwpToolImage: "Image",
  hwpToolMemo: "Memo",
  hwpToolExport: "Export",
  hwpUnsavedBadge: "Unsaved changes",
  hwpParagraphLabel: "Paragraph",
  hwpDeleteParagraph: "Delete Para",
  hwpAlignLeft: "Align Left",
  hwpAlignRight: "Align Right",
  hwpAlignJustify: "Justify",
  hwpFontSize: "Font size",
  hwpTextColor: "Text color",
  hwpLineSpacing: "Line spacing",
  hwpSpaceBefore: "Before",
  hwpSpaceAfter: "After",
  hwpInsertHere: "Add paragraph here",
  hwpDropParagraphHint: "Drag onto page to drop a paragraph",
  hwpDragSpacingHint: "Drag up/down to adjust paragraph spacing",
  hwpTableRows: "Rows",
  hwpTableCols: "Cols",
  hwpDeleteRow: "Delete Row",
  hwpDeleteCol: "Delete Col",
  hwpSelectImage: "Choose image",
  hwpImageWidth: "Width",
  hwpImageHeight: "Height",
  hwpImageAlt: "Description",
  hwpInsertImage: "Insert image",
  hwpMemoAuthor: "Author",
  hwpMemoContent: "Memo text",
  hwpMemoAdded: "Memo added.",
  hwpTextApplied: "Text applied.",
  hwpSynced: "Synced",
  hwpSyncing: "Syncing…",
  hwpDirectEditTag: "Direct edit",
  hwpRulerToggle: "Ruler",
  hwpRulerLabel: "Document horizontal ruler",
  hwpMemoEmptyError: "Enter memo text before adding.",
  hwpMemoOverlapError: "A memo already exists on this paragraph.",
  hwpEditFailed: "Could not apply edit.",
  hwpUndo: "Undo",
  hwpRedo: "Redo",
  hwpInsertRow: "+Row",
  hwpInsertCol: "+Col",
  hwpTableTarget: "Table",
  hwpRowIndex: "Row #",
  hwpColIndex: "Col #",
  hwpPictureTarget: "Image",
  hwpResizeImage: "Resize",
  hwpDeleteImage: "Delete Image",
  hwpImageResized: "Image resized.",
  hwpImageDeleted: "Image deleted.",
  hwpMemoUpdated: "Memo updated.",
  hwpMemoDeleted: "Memo deleted.",
  hwpMemoSave: "Save",
  hwpMemoDelete: "Delete",
  hwpMemoListEmpty: "No memos yet.",
  hwpExportAction: "Export",
  hwpExportPdfNotice: "Exported as PDF.",
};
