export interface EditUiMessages {
  /** The secondary pane's edits were moved to their own tab, because both panes changed one tab. */
  workspaceCopyKept?: string;
}

export const editsKoUi: EditUiMessages = {
  workspaceCopyKept:
    "두 창에서 같은 탭을 각각 변경하여 보조 창의 내용을 이 별도 탭에 보관했습니다. 두 창의 편집은 서로 동기화되지 않습니다.",
};

export const editsEnUi: EditUiMessages = {
  workspaceCopyKept:
    "Both panes changed the same tab, so the secondary pane's version was kept in this separate tab. Edits are not synchronized between panes.",
};
