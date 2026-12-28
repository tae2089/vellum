/** Words of the controls for sound and video stored in a page (#3381). */
export interface MediaUiMessages {
  mediaPlayAudio?: string;
  mediaPlayVideo?: string;
  mediaClose?: string;
  mediaFailed?: string;
}

export const mediaEnUi: MediaUiMessages = {
  mediaPlayAudio: "Play sound: {title}",
  mediaPlayVideo: "Play video: {title}",
  mediaClose: "Close player",
  mediaFailed: "This clip cannot be played.",
};

export const mediaKoUi: MediaUiMessages = {
  mediaPlayAudio: "소리 재생: {title}",
  mediaPlayVideo: "동영상 재생: {title}",
  mediaClose: "재생기 닫기",
  mediaFailed: "이 파일은 재생할 수 없습니다.",
};
