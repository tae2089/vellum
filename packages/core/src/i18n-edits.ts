export interface EditUiMessages {
  /** The secondary pane's edits were moved to their own tab, because both panes changed one tab. */
  workspaceCopyKept?: string;
  watermarkText?: string;
  watermarkOpacity?: string;
  watermarkPages?: string;
  watermarkCurrentPage?: string;
  watermarkAllPages?: string;
  watermarkAdd?: string;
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
  remainingRedactionsTitle: "가린 정보가 남아 있을 수 있습니다",
  remainingRedactionsDescription:
    "표시하지 않은 다음 항목에 가린 정보가 남아 있을 수 있습니다. 보안상 실제 문구는 표시하지 않습니다.",
  remainingRedactionKindNote: "메모",
  remainingRedactionKindField: "입력 칸",
  remainingRedactionKindBookmark: "책갈피",
  remainingRedactionKindLink: "링크",
  remainingRedactionKindAttachment: "첨부 파일",
  remainingRedactionKindPattern: "무늬",
  remainingRedactionOnPage: "{page}쪽",
  remainingRedactionGoTo: "이동",
  remainingRedactionGoAndRedact: "이동 후 가리기",
  remainingRedactionContinue: "그대로 진행",
  remainingRedactionCancel: "취소",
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
};
