import { lineTextOffset } from "../docx-inline.js";
import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { computeDocxLineHeight } from "../docx-style-props.js";
import type { DocxParagraph } from "../docx-types.js";
import { largestLineFont } from "./line-vertical.js";

export function listMarkerFields(para: DocxParagraph, index: number, offset: number) {
  if (index !== 0 || !para.listMarker) return undefined;
  return {
    listMarker: para.listMarkerImage ? undefined : para.listMarker,
    listMarkerImage: para.listMarkerImage,
    listMarkerOffset: offset,
    listMarkerStyle: para.listMarkerStyle,
  };
}

export function sizeFirstListLine(first: { height: number } | undefined, para: DocxParagraph) {
  if (!first || !para.listMarker) return;
  const font = para.listMarkerStyle?.fontSize;
  if (font)
    first.height = Math.max(
      first.height,
      computeDocxLineHeight(font, para.lineSpacing, para.listMarkerStyle?.fontFamily),
    );
  const image = para.listMarkerImage;
  if (image && para.lineSpacing?.rule !== "exact") {
    first.height = Math.max(
      first.height,
      image.heightPt + (font ?? para.defaultFontSize ?? 11) * 0.4,
    );
  }
}

export function alignPictureBullet(line: LayoutLine): void {
  if (!line.listMarkerImage || line.baseline !== undefined) return;
  const natural = lineTextOffset(line) + largestLineFont(line) * 0.85;
  line.baseline = Math.max(natural, line.listMarkerImage.heightPt);
}

/** An image marker is a visual only. It does not add a span or characters to the document. */
export function placePictureBullet(page: DocxLayoutPage, line: LayoutLine): void {
  const image = line.listMarkerImage;
  if (!image) return;
  const baseline = line.baseline ?? lineTextOffset(line) + largestLineFont(line) * 0.85;
  page.images.push({
    ...image,
    x: line.x - (line.listMarkerOffset ?? image.widthPt),
    y: line.y + baseline - image.heightPt,
    width: image.widthPt,
    height: image.heightPt,
    pictureBulletFallback: {
      color: line.listMarkerStyle?.color ?? "#111827",
      fontSize: line.listMarkerStyle?.fontSize ?? line.runs[0]?.style.fontSize ?? 11,
    },
  });
}
