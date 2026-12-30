import {
  type AnnotationKeyUiMessages,
  annotationKeysEnUi,
  annotationKeysKoUi,
} from "./i18n-annotation-keys.js";
import { type MediaUiMessages, mediaEnUi, mediaKoUi } from "./i18n-media.js";

/** Words of the viewer's own controls: the top bar, its More menu, the page bar and media. */
export interface ControlUiMessages extends MediaUiMessages, AnnotationKeyUiMessages {
  moreActions?: string;
  themeLabel?: string;
  pageBarLabel?: string;
  modeLabel?: string;
  modeView?: string;
  modeAnnotate?: string;
  annotationTools?: string;
  xfdfFile?: string;
  documentTools?: string;
  sheets?: string;
  emptyTitle?: string;
}

export const controlEnUi: ControlUiMessages = {
  ...mediaEnUi,
  ...annotationKeysEnUi,
  moreActions: "More",
  themeLabel: "Theme",
  pageBarLabel: "Page and zoom",
  modeLabel: "Mode",
  modeView: "View",
  modeAnnotate: "Annotate",
  annotationTools: "Annotation tools",
  xfdfFile: "Annotation file",
  documentTools: "Document tools",
  sheets: "Sheets",
  emptyTitle: "Drop a document here",
};

export const controlKoUi: ControlUiMessages = {
  ...mediaKoUi,
  ...annotationKeysKoUi,
  moreActions: "더보기",
  themeLabel: "화면 테마",
  pageBarLabel: "쪽 이동과 확대",
  modeLabel: "모드",
  modeView: "보기",
  modeAnnotate: "주석",
  annotationTools: "주석 도구",
  xfdfFile: "주석 파일",
  documentTools: "문서 도구",
  sheets: "시트",
  emptyTitle: "여기에 문서를 놓으세요",
};
