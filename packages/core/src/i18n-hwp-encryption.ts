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
};
