import { documentWarnings } from "../../../document-warnings.js";
import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { PictureBounds } from "../../office-picture.js";
import { visitOfficeTags } from "../../office-xml-balance.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../../office-zip.js";
import { parseCellRef } from "../xlsx-cols.js";
import { parseSheetRels } from "../xlsx-links.js";
import { resolveXlsxCellRect, type XlsxGridLayout } from "../xlsx-renderer.js";
import type { XlsxSheet } from "../xlsx-types.js";

// Keys are one-based cell vm indexes. A null entry is a recognized image with no usable local media.
type ImageCatalog = Map<number, string | null>;
const imageCatalogs = new WeakMap<ZipReadBudget, Promise<ImageCatalog>>();
const richType = "XLRICHVALUE";
const richPath = "xl/richdata";

function xmlIndex(raw: string | null | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) return -1;
  const index = Number(raw);
  return Number.isSafeInteger(index) ? index : -1;
}

/** Value metadata indexes are one-based for the cell and zero-based inside records. */
function richValueRefs(metadata: string): number[] {
  const types = matchTagBlocks(metadata, "metadataType");
  const typeIndex = types.findIndex((type) => getXmlAttr(type.header, "name") === richType);
  if (typeIndex < 0) return [];
  const future =
    matchTagBlocks(metadata, "futureMetadata").find(
      (block) => getXmlAttr(block.header, "name") === richType,
    )?.body ?? "";
  const futures = matchTagBlocks(future, "bk").map((record) =>
    xmlIndex(getXmlAttr(matchTagBlocks(record.body, "rvb")[0]?.header ?? "", "i")),
  );
  const records = matchTagBlocks(metadata, "valueMetadata")[0]?.body ?? "";
  return matchTagBlocks(records, "bk").map((record) => {
    const property = matchTagBlocks(record.body, "rc").find(
      (tag) => xmlIndex(getXmlAttr(tag.header, "t")) === typeIndex + 1,
    );
    return futures[xmlIndex(getXmlAttr(property?.header ?? "", "v"))] ?? -1;
  });
}

function imageFieldIndices(structures: string): Array<number | null | undefined> {
  return matchTagBlocks(structures, "s").map((tag) => {
    const type = getXmlAttr(tag.header, "t")?.toLowerCase();
    if (type === "_webimage") return null;
    if (type !== "_localimage") return undefined;
    return matchTagBlocks(tag.body, "k").findIndex(
      (field) => getXmlAttr(field.header, "n") === "_rvRel:LocalImageIdentifier",
    );
  });
}

function readRichImage(
  value: { header: string; body: string },
  structureFields: Array<number | null | undefined>,
  orderedPaths: readonly (string | null)[],
): string | null | undefined {
  const field = structureFields[xmlIndex(getXmlAttr(value.header, "s"))];
  if (field === undefined) return undefined;
  if (field === null || field < 0) return null;
  const slot = xmlIndex(matchTagBlocks(value.body, "v")[field]?.body.trim());
  return orderedPaths[slot] ?? null;
}

async function readImageCatalog(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  budget: ZipReadBudget,
): Promise<ImageCatalog> {
  const catalog: ImageCatalog = new Map();
  const parts = new Map(entries.map((entry) => [entry.name.toLowerCase(), entry]));
  const read = (name: string) => {
    const part = parts.get(name);
    return part ? readZipEntryText(bytes, part, { budget }) : Promise.resolve("");
  };
  const refs = richValueRefs(await read("xl/metadata.xml"));
  if (!refs.some((ref) => ref !== -1)) return catalog;
  const [structures, values, relationIds, relationships] = await Promise.all([
    read(`${richPath}/rdrichvaluestructure.xml`),
    read(`${richPath}/rdrichvalue.xml`),
    read(`${richPath}/richvaluerel.xml`),
    read(`${richPath}/_rels/richvaluerel.xml.rels`),
  ]);
  const rels = parseSheetRels(relationships, richPath);
  const paths = matchTagBlocks(relationIds, "rel").map((rel) => {
    const rid = getXmlAttr(rel.header, "r:id");
    const path = rid ? rels.get(rid)?.toLowerCase() : undefined;
    return path?.startsWith("xl/media/") ? (parts.get(path)?.name ?? null) : null;
  });
  const fields = imageFieldIndices(structures);
  const images = matchTagBlocks(values, "rv").map((value) => readRichImage(value, fields, paths));
  for (const [i, ref] of refs.entries()) {
    const path = images[ref];
    if (path !== undefined) catalog.set(i + 1, path);
  }
  return catalog;
}

export async function applyInCellImages(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetXml: string,
  sheet: XlsxSheet,
  warnings: string[],
  budget: ZipReadBudget,
): Promise<void> {
  if (!/\bvm\s*=/.test(sheetXml)) return;
  let pending = imageCatalogs.get(budget);
  if (!pending) {
    pending = readImageCatalog(bytes, entries, budget);
    imageCatalogs.set(budget, pending);
  }
  const catalog = await pending;
  if (catalog.size === 0) return;
  visitOfficeTags(sheetXml, (tag, attrs, _start, closing) => {
    if (closing || tag.slice(tag.lastIndexOf(":") + 1) !== "c") return;
    const path = catalog.get(xmlIndex(getXmlAttr(attrs, "vm")));
    if (path === undefined) return;
    const ref = getXmlAttr(attrs, "r");
    if (!ref || !/^[A-Z]{1,3}[1-9]\d{0,6}$/i.test(ref)) return;
    const { row, col } = parseCellRef(ref);
    const key = `${row}:${col}`;
    const cell = sheet.cells.get(key);
    if (cell?.rawType !== "e") return;
    cell.value = "";
    if (path) {
      sheet.inCellImages ??= new Map();
      const rowImages = sheet.inCellImages.get(row) ?? new Map<number, string>();
      rowImages.set(col, path);
      sheet.inCellImages.set(row, rowImages);
    } else if (!warnings.includes(documentWarnings.xlsxInCellImage)) {
      warnings.push(documentWarnings.xlsxInCellImage);
    }
  });
}

export function placeInCellImages(sheet: XlsxSheet, layout: XlsxGridLayout) {
  const placed: Array<{ bounds: PictureBounds; mediaPath: string; inCell: true }> = [];
  if (!sheet.inCellImages) return placed;
  for (let row = layout.rowStart; row < layout.rowEnd; row++) {
    const rowImages = sheet.inCellImages.get(row);
    if (!rowImages) continue;
    for (const [col, mediaPath] of rowImages) {
      const key = `${row}:${col}`;
      if (layout.hiddenCells.has(key)) continue;
      const { x, y, w, h } = resolveXlsxCellRect(layout, row, col, layout.mergeByOrigin.get(key));
      if (w > 4 && h > 4)
        placed.push({
          bounds: { x: x + 2, y: y + 2, width: w - 4, height: h - 4 },
          mediaPath,
          inCell: true,
        });
    }
  }
  return placed;
}

export function containInCellImage(bounds: PictureBounds, bitmap: ImageBitmap): PictureBounds {
  const scale = Math.min(bounds.width / bitmap.width, bounds.height / bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  return {
    x: bounds.x + (bounds.width - width) / 2,
    y: bounds.y + (bounds.height - height) / 2,
    width,
    height,
  };
}
