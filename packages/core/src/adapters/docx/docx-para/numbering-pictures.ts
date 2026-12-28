import { detectOfficeImageMime } from "../../office-image-bitmap.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { extractImageFromRun, extractVmlImageFromRun } from "../docx-notes.js";
import type { DocxImageBlock } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseRelationships } from "../docx-xml.js";

/** Read only embedded images from the numbering part's own relationships, not the body part. */
export function numberingPictureBullets(
  numberingXml: string,
  relsXml: string,
  media: ReadonlyMap<string, Uint8Array>,
): Map<string, DocxImageBlock> {
  const pictures = new Map<string, DocxImageBlock>();
  if (!relsXml || !numberingXml.includes("<w:numPicBullet")) return pictures;
  const rels = parseRelationships(relsXml);
  for (const definition of matchBalancedTags(numberingXml, ["w:numPicBullet"])) {
    const id = getXmlAttr(definition.attrs, "w:numPicBulletId");
    if (id === null || pictures.has(id)) continue;
    const image =
      extractVmlImageFromRun(definition.body, rels) ?? extractImageFromRun(definition.body, rels);
    if (!image) continue;
    const bytes = media.get(image.mediaPath);
    if (!bytes || !detectOfficeImageMime(image.mediaPath, bytes)) continue;
    pictures.set(id, sizePictureBullet(image, definition.body));
  }
  return pictures;
}

function sizePictureBullet(image: DocxImageBlock, xml: string): DocxImageBlock {
  const shape = matchTagBlocks(xml, "v:shape")[0];
  const css = getXmlAttr(shape?.header ?? "", "style") ?? "";
  const sized = shape
    ? /\bwidth\s*:/.test(css) && /\bheight\s*:/.test(css)
    : xml.includes("<wp:extent");
  const scale = Math.min(1, (sized ? 144 : 11) / Math.max(image.widthPt, image.heightPt));
  return {
    kind: "image",
    mediaPath: image.mediaPath,
    widthPt: image.widthPt * scale,
    heightPt: image.heightPt * scale,
    pictureStyle: image.pictureStyle,
  };
}
