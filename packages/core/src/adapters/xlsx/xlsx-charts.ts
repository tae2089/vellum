import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseOoxmlChartXml } from "../office-charts-omml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import type { XlsxSheetChart, XlsxSheetImage } from "./xlsx-types.js";

const EMU_PER_PX = 9525;
const DEFAULT_COL_PX = 104;
const DEFAULT_ROW_PX = 26;

function normalizeZipPath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const part of `${base}/${target}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function parseRelsMap(xml: string, baseDir: string): Map<string, string> {
  const rels = new Map<string, string>();
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (id && target) rels.set(id, normalizeZipPath(baseDir, target));
  }
  return rels;
}

function firstTag(xml: string, names: readonly string[]) {
  for (const name of names) {
    const hit = matchTagBlocks(xml, name)[0];
    if (hit) return hit;
  }
  return undefined;
}

function readAnchorCoord(
  xml: string,
  tagNames: readonly string[],
): { col: number; row: number } | null {
  const block = firstTag(xml, tagNames);
  if (!block) return null;
  const colRaw = firstTag(block.body, ["xdr:col", "col"])?.body ?? "0";
  const rowRaw = firstTag(block.body, ["xdr:row", "row"])?.body ?? "0";
  const col = Math.max(0, Number.parseInt(colRaw.trim(), 10) || 0);
  const row = Math.max(0, Number.parseInt(rowRaw.trim(), 10) || 0);
  return { col, row };
}

function readAnchorExtPx(xml: string): { widthPx: number; heightPx: number } | null {
  const ext = firstTag(xml, ["xdr:ext", "ext"]);
  if (!ext) return null;
  const cx = Number.parseFloat(getXmlAttr(ext.header, "cx") ?? "0");
  const cy = Number.parseFloat(getXmlAttr(ext.header, "cy") ?? "0");
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null;
  return {
    widthPx: Math.max(16, Math.round(cx / EMU_PER_PX)),
    heightPx: Math.max(16, Math.round(cy / EMU_PER_PX)),
  };
}

function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

async function parseSingleChartAnchor(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  anchorBody: string,
  drawRels: Map<string, string>,
  budget: ZipReadBudget,
): Promise<{ chart?: XlsxSheetChart; warning?: string }> {
  const chartTag = /<(?:c:)?chart\b[^>]*>/.exec(anchorBody);
  if (!chartTag) return {};
  const from = readAnchorCoord(anchorBody, ["xdr:from", "from"]) ?? { col: 0, row: 0 };
  const to = readAnchorCoord(anchorBody, ["xdr:to", "to"]) ?? {
    col: from.col + 6,
    row: from.row + 12,
  };
  const base = {
    fromCol: from.col,
    fromRow: from.row,
    toCol: Math.max(from.col + 2, to.col),
    toRow: Math.max(from.row + 4, to.row),
  };
  const rId = getXmlAttr(chartTag[0], "r:id");
  const chartPath = rId ? drawRels.get(rId) : undefined;
  const chartEntry = chartPath ? findEntry(entries, chartPath) : undefined;
  if (!chartPath || !chartEntry) {
    return {
      chart: { ...base, chart: null, fallbackLabel: "Chart unavailable" },
      warning: `Embedded chart missing: ${chartPath ?? rId ?? "unknown"}`,
    };
  }
  const parsed = parseOoxmlChartXml(await readZipEntryText(bytes, chartEntry, { budget }));
  if (!parsed.series.some((s) => s.values.length > 0)) {
    return {
      chart: { ...base, chart: null, fallbackLabel: parsed.title || "Chart unavailable" },
      warning: `Unsupported or empty chart: ${chartPath}`,
    };
  }
  return { chart: { ...base, chart: parsed } };
}

function parseSingleImageAnchor(
  anchorBody: string,
  drawRels: Map<string, string>,
  entries: ZipEntryMeta[],
): { image?: XlsxSheetImage; warning?: string } {
  const blip = firstTag(anchorBody, ["a:blip", "blip"]);
  const hasPic = Boolean(firstTag(anchorBody, ["xdr:pic", "pic"]));
  const rId = blip ? getXmlAttr(blip.header, "r:embed") : null;
  if (!rId) {
    return hasPic ? { warning: "Embedded worksheet image is missing relationship ID." } : {};
  }
  const mediaPath = drawRels.get(rId);
  if (!mediaPath || !findEntry(entries, mediaPath)) {
    return { warning: `Embedded worksheet image missing: ${mediaPath ?? rId}` };
  }
  const from = readAnchorCoord(anchorBody, ["xdr:from", "from"]) ?? { col: 0, row: 0 };
  const explicitTo = readAnchorCoord(anchorBody, ["xdr:to", "to"]);
  const extPx = readAnchorExtPx(anchorBody);
  const toCol = explicitTo
    ? Math.max(from.col, explicitTo.col)
    : from.col + Math.max(0, Math.ceil((extPx?.widthPx ?? 160) / DEFAULT_COL_PX) - 1);
  const toRow = explicitTo
    ? Math.max(from.row, explicitTo.row)
    : from.row + Math.max(0, Math.ceil((extPx?.heightPx ?? 120) / DEFAULT_ROW_PX) - 1);
  return {
    image: {
      fromCol: from.col,
      fromRow: from.row,
      toCol,
      toRow,
      mediaPath,
      ...(!explicitTo && extPx ? extPx : {}),
    },
  };
}

async function collectDrawingAnchors(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  drawingPath: string,
  drawingEntry: ZipEntryMeta,
  budget: ZipReadBudget,
): Promise<{ charts: XlsxSheetChart[]; images: XlsxSheetImage[]; warnings: string[] }> {
  const charts: XlsxSheetChart[] = [];
  const images: XlsxSheetImage[] = [];
  const warnings: string[] = [];
  const drawParts = drawingPath.split("/");
  const drawFile = drawParts.pop() ?? "";
  const drawDir = drawParts.join("/");
  const drawRelsEntry = findEntry(entries, `${drawDir}/_rels/${drawFile}.rels`);
  const drawRels = drawRelsEntry
    ? parseRelsMap(await readZipEntryText(bytes, drawRelsEntry, { budget }), drawDir)
    : new Map<string, string>();
  const drawXml = await readZipEntryText(bytes, drawingEntry, { budget });
  const anchors = [
    ...matchTagBlocks(drawXml, "xdr:twoCellAnchor"),
    ...matchTagBlocks(drawXml, "xdr:oneCellAnchor"),
    ...matchTagBlocks(drawXml, "twoCellAnchor"),
    ...matchTagBlocks(drawXml, "oneCellAnchor"),
  ];
  for (const anchor of anchors) {
    const res = await parseSingleChartAnchor(bytes, entries, anchor.body, drawRels, budget);
    if (res.chart) charts.push(res.chart);
    if (res.warning) warnings.push(res.warning);
    const imgRes = parseSingleImageAnchor(anchor.body, drawRels, entries);
    if (imgRes.image) images.push(imgRes.image);
    if (imgRes.warning) warnings.push(imgRes.warning);
  }
  return { charts, images, warnings };
}

/**
 * Parses embedded XLSX drawing anchors (both `xdr:`-prefixed and unprefixed openpyxl XML),
 * linked OOXML chart XML files, and worksheet images with EMU sizing (#522, #670, #709).
 */
export async function parseXlsxSheetCharts(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  budget: ZipReadBudget,
): Promise<{ charts: XlsxSheetChart[]; images: XlsxSheetImage[]; warnings: string[] }> {
  const drawingTag = matchTagBlocks(sheetXml, "drawing")[0];
  const drawingRId = drawingTag ? getXmlAttr(drawingTag.header, "r:id") : null;
  if (!drawingRId) return { charts: [], images: [], warnings: [] };

  const sheetParts = sheetPath.split("/");
  const sheetFile = sheetParts.pop() ?? "";
  const sheetDir = sheetParts.join("/");
  const sheetRelsEntry = findEntry(entries, `${sheetDir}/_rels/${sheetFile}.rels`);
  if (!sheetRelsEntry) return { charts: [], images: [], warnings: [] };
  const sheetRels = parseRelsMap(
    await readZipEntryText(bytes, sheetRelsEntry, { budget }),
    sheetDir,
  );
  const drawingPath = sheetRels.get(drawingRId);
  const drawingEntry = drawingPath ? findEntry(entries, drawingPath) : undefined;
  if (!drawingPath || !drawingEntry) {
    return {
      charts: [],
      images: [],
      warnings: [`Drawing XML missing: ${drawingPath ?? drawingRId}`],
    };
  }
  return collectDrawingAnchors(bytes, entries, drawingPath, drawingEntry, budget);
}
