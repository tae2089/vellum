import { type MediaUiMessages, mediaEnUi, mediaKoUi } from "./i18n-media.js";

/** Words of the viewer's own controls: the top bar, its More menu, the page bar and media. */
export interface ControlUiMessages extends MediaUiMessages {
  moreActions?: string;
  themeLabel?: string;
  pageBarLabel?: string;
}

export const controlEnUi: ControlUiMessages = {
  ...mediaEnUi,
  moreActions: "More",
  themeLabel: "Theme",
  pageBarLabel: "Page and zoom",
};

export const controlKoUi: ControlUiMessages = {
  ...mediaKoUi,
  moreActions: "더보기",
  themeLabel: "화면 테마",
  pageBarLabel: "쪽 이동과 확대",
};
