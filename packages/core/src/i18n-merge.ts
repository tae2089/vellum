export interface MergeUiMessages {
  mergeFileFailed?: string;
  saveFailedNotice?: string;
  saveAgain?: string;
}

export const mergeKoUi: MergeUiMessages = {
  mergeFileFailed: "파일을 병합하지 못했습니다",
  saveFailedNotice: "저장하지 못했어요. 편집한 내용은 이 화면에 그대로 있어요.",
  saveAgain: "다시 저장",
};

export const mergeEnUi: MergeUiMessages = {
  mergeFileFailed: "Failed to merge file",
  saveFailedNotice: "Couldn't save. Your edits are still here.",
  saveAgain: "Save again",
};
