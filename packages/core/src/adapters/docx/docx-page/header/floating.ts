import { anchoredBox, type DocxAnchor } from "../../docx-anchor.js";
import type { DocxLayoutPage, LayoutImage } from "../../docx-layout-types.js";
import type { DocxPageSetup } from "../../docx-types.js";

type Picture = Pick<LayoutImage, "mediaPath" | "width" | "height">;

/** Room larger than this share of the body in both directions would push all text away. */
const MAX_SHARE = 0.6;

function frameOf(page: DocxLayoutPage, setup: DocxPageSetup, y: number) {
  const contentWidth = page.width - setup.marginLeft - setup.marginRight;
  return {
    current: page,
    widthPt: page.width,
    heightPt: page.height,
    marginLeft: setup.marginLeft,
    marginTop: setup.marginTop,
    pageSetup: setup,
    contentWidth,
    columnWidth: contentWidth,
    y,
  };
}

/** Header pictures lie under all text, whatever `behindDoc` says (#2511). */
export function pushHeaderPicture(
  page: DocxLayoutPage,
  setup: DocxPageSetup,
  y: number,
  image: Picture,
  anchor: DocxAnchor,
) {
  const at = anchoredBox(
    { ...anchor, wrap: "none" },
    frameOf(page, setup, y),
    setup.marginLeft,
    image.width,
    image.height,
  );
  page.images.push({ ...image, ...at, behindDoc: true, underText: true });
}

/** Keeps the body text of a new page clear of a wrapped header picture (#3465). */
export function reservePicture(
  page: DocxLayoutPage,
  setup: DocxPageSetup,
  y: number,
  image: Picture,
  anchor: DocxAnchor,
) {
  if (anchor.wrap === "none" || anchor.behind) return;
  const bodyWidth = page.width - setup.marginLeft - setup.marginRight;
  const bodyHeight = page.height - setup.marginTop - setup.marginBottom;
  if (image.width > bodyWidth * MAX_SHARE && image.height > bodyHeight * MAX_SHARE) return;
  anchoredBox(anchor, frameOf(page, setup, y), setup.marginLeft, image.width, image.height);
}
