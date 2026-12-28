import { documentWarnings } from "../../../document-warnings.js";
import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { OfficeBitmapCache } from "../../office-bitmap-cache.js";
import { decodeOfficeImageBitmap } from "../../office-image-bitmap.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../../office-zip.js";
import { parseSheetRels } from "../xlsx-links.js";
import { XLSX_BANNER_H, type XlsxGridLayout } from "../xlsx-renderer.js";

/** Finds the worksheet's own picture, not a drawing-layer object. */
export async function readSheetBackground(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  warnings: string[],
  budget: ZipReadBudget,
): Promise<string | undefined> {
  if (!sheetXml.includes("picture")) return undefined;
  const picture = matchTagBlocks(sheetXml, "picture")[0];
  if (!picture) return undefined;
  const slash = sheetPath.lastIndexOf("/");
  const folder = sheetPath.slice(0, slash);
  const relsPath = `${folder}/_rels/${sheetPath.slice(slash + 1)}.rels`.toLowerCase();
  const relsEntry = entries.find((entry) => entry.name.toLowerCase() === relsPath);
  const rel = getXmlAttr(picture.header, "r:id");
  if (rel && relsEntry) {
    const rels = parseSheetRels(await readZipEntryText(bytes, relsEntry, { budget }), folder);
    const target = rels.get(rel)?.toLowerCase();
    if (target?.startsWith("xl/media/")) {
      const mediaEntry = entries.find((entry) => entry.name.toLowerCase() === target);
      if (mediaEntry) return mediaEntry.name;
    }
  }
  if (!warnings.includes(documentWarnings.xlsxSheetBackground)) {
    warnings.push(documentWarnings.xlsxSheetBackground);
  }
  return undefined;
}

export async function prepareSheetBackground(
  path: string | undefined,
  media: Map<string, Uint8Array> | undefined,
  cache: Map<string, ImageBitmap | null>,
  foreground: readonly { mediaPath: string; bitmap: ImageBitmap | null }[],
  onWarning?: (message: string) => void,
): Promise<ImageBitmap | null> {
  if (!path) return null;
  const protectedKeys = new Set<string>();
  if (cache instanceof OfficeBitmapCache) {
    for (const image of foreground) {
      if (image.bitmap) protectedKeys.add(cache.lru.resolveCanonical(image.mediaPath));
    }
  }
  const { bitmap } = await decodeOfficeImageBitmap(path, media?.get(path), cache, {
    protectedKeys,
  });
  if (!bitmap) onWarning?.(documentWarnings.xlsxSheetBackground);
  return bitmap;
}

export function paintSheetBackground(
  ctx: CanvasRenderingContext2D,
  bitmap: ImageBitmap | null,
  layout: XlsxGridLayout,
  rightToLeft: boolean,
  onWarning?: (message: string) => void,
): void {
  if (!bitmap) return;
  let tile: CanvasPattern | null;
  try {
    tile = ctx.createPattern(bitmap, "repeat");
  } catch {
    // An overlapping render may have evicted the bitmap before paint.
    tile = null;
  }
  if (!tile) {
    onWarning?.(documentWarnings.xlsxSheetBackground);
    return;
  }
  const left = rightToLeft ? 0 : layout.rowHeaderW;
  const top = XLSX_BANNER_H + layout.colHeaderH;
  const width = layout.width - layout.rowHeaderW;
  ctx.save();
  ctx.translate(left, top);
  ctx.fillStyle = tile;
  ctx.fillRect(0, 0, width, layout.height - top);
  ctx.restore();
}
