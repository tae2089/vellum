import { documentWarnings } from "../../../document-warnings.js";
import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { decodeOfficeImagesBatch } from "../../office-image-bitmap.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../../office-zip.js";
import { parseSheetRels } from "../xlsx-links.js";
import type { XlsxHeaderFooter, XlsxHeaderPicture } from "./header-footer.js";
import { readHeaderPictureStyle } from "./header-picture-effects.js";

async function partRelationships(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  path: string,
  budget: ZipReadBudget,
) {
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash);
  const rel = `${dir}/_rels/${path.slice(slash + 1)}.rels`.toLowerCase();
  const entry = entries.find(({ name }) => name.toLowerCase() === rel);
  return entry ? parseSheetRels(await readZipEntryText(bytes, entry, { budget }), dir) : undefined;
}

const CSS_PIXELS: Record<string, number> = {
  pt: 96 / 72,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
};
function pictureSize(style: string, side: "width" | "height") {
  const match = new RegExp(
    `(?:^|;)\\s*${side}\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*(pt|px|in|cm|mm)\\s*(?:;|$)`,
    "i",
  ).exec(style);
  if (!match) return undefined;
  const size = Number(match[1]) * CSS_PIXELS[match[2].toLowerCase()];
  return size > 0 ? Math.min(size, 4096) : undefined;
}

/** Excel saves print pictures separately from the worksheet's comment and form-control VML. */
export async function readHeaderFooterPictures(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  budget: ZipReadBudget,
): Promise<Map<string, XlsxHeaderPicture> | undefined> {
  if (!sheetXml.includes("legacyDrawingHF") || !sheetXml.includes("headerFooter")) return undefined;
  const id = getXmlAttr(matchTagBlocks(sheetXml, "legacyDrawingHF")[0]?.header ?? "", "r:id");
  if (!id) return undefined;
  const rels = await partRelationships(bytes, entries, sheetPath, budget);
  const target = rels?.get(id)?.toLowerCase();
  const vml = target?.startsWith("xl/") && entries.find((e) => e.name.toLowerCase() === target);
  if (!vml) return undefined;
  const imageRels = await partRelationships(bytes, entries, vml.name, budget);
  if (!imageRels?.size) return undefined;
  const drawing = await readZipEntryText(bytes, vml, { budget });
  return parseHeaderFooterPictures(drawing, imageRels, entries);
}

function parseHeaderFooterPictures(
  drawing: string,
  imageRels: ReadonlyMap<string, string>,
  entries: readonly ZipEntryMeta[],
) {
  const pictures = new Map<string, XlsxHeaderPicture>();
  const parts = new Map(entries.map(({ name }) => [name.toLowerCase(), name]));
  for (const shape of matchTagBlocks(drawing, "v:shape")) {
    const place = getXmlAttr(shape.header, "id")?.trim().toUpperCase();
    if (!place || !/^[LCR][HF](?:EVEN|FIRST)?$/.test(place) || pictures.has(place)) continue;
    const image = matchTagBlocks(shape.body, "v:imagedata")[0]?.header ?? "";
    const rel = getXmlAttr(image, "o:relid") ?? getXmlAttr(image, "r:id");
    const wanted = rel && imageRels.get(rel)?.toLowerCase();
    const path = wanted?.startsWith("xl/media/") ? parts.get(wanted) : undefined;
    if (!path) continue;
    const style = getXmlAttr(shape.header, "style") ?? "";
    pictures.set(place, {
      path,
      width: pictureSize(style, "width"),
      height: pictureSize(style, "height"),
      style: readHeaderPictureStyle(image),
    });
  }
  return pictures.size ? pictures : undefined;
}

export async function prepareHeaderFooterPictures(
  saved: XlsxHeaderFooter | undefined,
  media: ReadonlyMap<string, Uint8Array> | undefined,
  cache: Map<string, ImageBitmap | null>,
  onWarning?: (warning: string) => void,
): Promise<ReadonlyMap<string, ImageBitmap | null> | undefined> {
  if (!saved?.pictures?.size) return undefined;
  const paths = [...new Set([...saved.pictures.values()].map(({ path }) => path))];
  const { bitmaps } = await decodeOfficeImagesBatch(paths, (path) => media?.get(path), cache);
  if (paths.some((path) => !bitmaps.get(path))) onWarning?.(documentWarnings.xlsxHeaderFooter);
  return bitmaps;
}
