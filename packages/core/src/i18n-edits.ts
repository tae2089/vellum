export interface EditUiMessages {
  /** The secondary pane's edits were moved to their own tab, because both panes changed one tab. */
  workspaceCopyKept?: string;
  watermarkText?: string;
  watermarkOpacity?: string;
  watermarkPages?: string;
  watermarkCurrentPage?: string;
  watermarkAllPages?: string;
  watermarkAdd?: string;
  watermarkColor?: string;
  watermarkRotation?: string;
  remainingRedactionsTitle?: string;
  remainingRedactionsDescription?: string;
  remainingRedactionKindNote?: string;
  remainingRedactionKindField?: string;
  remainingRedactionKindBookmark?: string;
  remainingRedactionKindLink?: string;
  remainingRedactionKindAttachment?: string;
  remainingRedactionKindPattern?: string;
  remainingRedactionOnPage?: string;
  remainingRedactionGoTo?: string;
  remainingRedactionGoAndRedact?: string;
  remainingRedactionContinue?: string;
  remainingRedactionCancel?: string;
  redactionSecurityRemovedTitle?: string;
  redactionSecurityRemovedMessage?: string;
  redactionSecuritySetNewPassword?: string;
  redactionSecuritySaveUnprotected?: string;
  redactionSecurityDialogLoadErrorTitle?: string;
  redactionSecurityDialogLoadError?: string;
  extractSecurityRemovedTitle?: string;
  extractSecurityRemovedMessage?: string;
  draftRecoveryPrompt?: string;
  draftRecoveryRestore?: string;
  draftRecoveryDiscard?: string;
}

export const editsKoUi: EditUiMessages = {
  workspaceCopyKept:
    "두 창에서 같은 탭을 각각 변경하여 보조 창의 내용을 이 별도 탭에 보관했습니다. 두 창의 편집은 서로 동기화되지 않습니다.",
  watermarkText: "워터마크 문구",
  watermarkOpacity: "불투명도",
  watermarkPages: "적용 범위",
  watermarkCurrentPage: "현재 페이지",
  watermarkAllPages: "전체 페이지",
  watermarkAdd: "워터마크 추가",
  watermarkColor: "색상",
  watermarkRotation: "회전 각도",
  remainingRedactionsTitle: "삭제한 정보가 남아 있을 수 있습니다",
  remainingRedactionsDescription:
    "표시하지 않은 다음 항목에 삭제한 정보가 남아 있을 수 있습니다. 보안상 실제 문구는 표시하지 않습니다.",
  remainingRedactionKindNote: "메모",
  remainingRedactionKindField: "입력 칸",
  remainingRedactionKindBookmark: "책갈피",
  remainingRedactionKindLink: "링크",
  remainingRedactionKindAttachment: "첨부 파일",
  remainingRedactionKindPattern: "무늬",
  remainingRedactionOnPage: "{page}쪽",
  remainingRedactionGoTo: "이동",
  remainingRedactionGoAndRedact: "이동 후 영구 삭제 도구 선택",
  remainingRedactionContinue: "그대로 진행",
  remainingRedactionCancel: "취소",
  redactionSecurityRemovedTitle: "기존 보안 설정이 해제됐습니다",
  redactionSecurityRemovedMessage:
    "영구 삭제를 적용하면서 기존 보안 설정이 해제됐습니다. 암호나 인쇄·편집 제한이 필요하면 새로 설정해 주세요.",
  redactionSecuritySetNewPassword: "새 암호 설정",
  redactionSecuritySaveUnprotected: "보안 없이 저장",
  redactionSecurityDialogLoadErrorTitle: "암호 설정 창을 열 수 없습니다",
  redactionSecurityDialogLoadError:
    "암호 설정 창을 불러오지 못했습니다. 다시 시도하거나 '보안 없이 저장'을 선택해 주세요.",
  extractSecurityRemovedTitle: "추출한 파일에 기존 보안 설정이 유지되지 않습니다",
  extractSecurityRemovedMessage:
    "이 문서의 원래 암호를 모두 확인할 수 없어 추출한 파일에는 기존 보안 설정이 포함되지 않습니다. 암호나 인쇄·편집 제한이 필요하면 새로 설정해 주세요.",
  draftRecoveryPrompt: "저장하지 않은 임시 작업(“{name}”)이 있습니다. 복구할까요?",
  draftRecoveryRestore: "복구",
  draftRecoveryDiscard: "버리기",
};

export const editsEnUi: EditUiMessages = {
  workspaceCopyKept:
    "Both panes changed the same tab, so the secondary pane's version was kept in this separate tab. Edits are not synchronized between panes.",
  watermarkText: "Watermark text",
  watermarkOpacity: "Opacity",
  watermarkPages: "Apply to",
  watermarkCurrentPage: "Current page",
  watermarkAllPages: "All pages",
  watermarkAdd: "Add watermark",
  watermarkColor: "Color",
  watermarkRotation: "Rotation",
  remainingRedactionsTitle: "Redacted information may remain",
  remainingRedactionsDescription:
    "The following unredacted items may still contain redacted information. Redacted text is never shown for privacy.",
  remainingRedactionKindNote: "Note",
  remainingRedactionKindField: "Form field",
  remainingRedactionKindBookmark: "Bookmark",
  remainingRedactionKindLink: "Link",
  remainingRedactionKindAttachment: "Attachment",
  remainingRedactionKindPattern: "Pattern",
  remainingRedactionOnPage: "Page {page}",
  remainingRedactionGoTo: "Go to location",
  remainingRedactionGoAndRedact: "Go & select Redact",
  remainingRedactionContinue: "Continue anyway",
  remainingRedactionCancel: "Cancel",
  redactionSecurityRemovedTitle: "Existing security settings were removed",
  redactionSecurityRemovedMessage:
    "Applying redactions removed the document's existing security settings. Set a new password if you need password protection or print and edit restrictions.",
  redactionSecuritySetNewPassword: "Set new password",
  redactionSecuritySaveUnprotected: "Save without security",
  redactionSecurityDialogLoadErrorTitle: "Could not open password settings",
  redactionSecurityDialogLoadError:
    "Could not load the password settings dialog. Please try again or choose Save without security.",
  extractSecurityRemovedTitle: "Existing security settings will not be kept",
  extractSecurityRemovedMessage:
    "Because the document's original passwords cannot all be verified, the extracted file will not keep the existing security settings. Set a new password if you need password protection or restrictions.",
  draftRecoveryPrompt: "Unsaved draft found for “{name}”. Restore it?",
  draftRecoveryRestore: "Restore",
  draftRecoveryDiscard: "Discard",
};
