import { documentWarnings } from "../../document-warnings.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { attachChartUserShapes, chartDrawingPictures } from "../office-chart/extras/index.js";
import { resolveChartTheme } from "../office-chart/theme-fill.js";
import { parseOoxmlChartXml } from "../office-charts-omml.js";
import { XLSX_MAX_COLS, XLSX_MAX_ROWS } from "../office-limits.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import {
  extractAnchorPicsAndShapes,
  isAnchorWithinExcelBounds,
  parseAnchorGeometry,
} from "./xlsx-drawings.js";
import { parseSheetRels } from "./xlsx-links.js";
import { readSavedXlsxSmartArt } from "./xlsx-page/saved-smart-art.js";
import type { XlsxSheetChart, XlsxSheetImage, XlsxSheetShape } from "./xlsx-types.js";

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

function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

function hasSmartArt(anchor: string): boolean {
  return matchTagBlocks(anchor, "graphicData").some(({ header, body }) => {
    const uri = getXmlAttr(header, "uri");
    return (
      uri === "http://schemas.openxmlformats.org/drawingml/2006/diagram" ||
      uri === "http://purl.oclc.org/ooxml/drawingml/diagram" ||
      matchTagBlocks(body, "dgm:relIds").length > 0
    );
  });
}

async function readChartPartRels(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  path: string,
  budget: ZipReadBudget,
) {
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash);
  const relPart = findEntry(entries, `${dir}/_rels/${path.slice(slash + 1)}.rels`);
  return { dir, xml: relPart ? await readZipEntryText(bytes, relPart, { budget }) : "" };
}

async function readChartUserDrawing(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  chartPath: string,
  chartXml: string,
  budget: ZipReadBudget,
): Promise<{ entry: ZipEntryMeta; xml: string } | undefined> {
  if (!chartXml.includes("userShapes")) return undefined;
  const shape = matchTagBlocks(chartXml, "c:userShapes")[0];
  const relId = shape && getXmlAttr(shape.header, "r:id");
  if (!relId) return undefined;
  const relPart = await readChartPartRels(bytes, entries, chartPath, budget);
  const target = parseSheetRels(relPart.xml, relPart.dir).get(relId);
  const part = target?.toLowerCase().startsWith("xl/") && findEntry(entries, target);
  return part ? { entry: part, xml: await readZipEntryText(bytes, part, { budget }) } : undefined;
}

function internalChartImagePath(header: string, dir: string) {
  const mode = getXmlAttr(header, "TargetMode")?.toLowerCase() ?? "internal";
  if (mode !== "internal" || !getXmlAttr(header, "Type")?.endsWith("/image")) return undefined;
  const target = getXmlAttr(header, "Target");
  if (!target || /^[a-z][a-z\d+.-]*:|^\/\/|\\/i.test(target)) return undefined;
  const path = normalizeZipPath(dir, target);
  return path.toLowerCase().startsWith("xl/media/") ? path : undefined;
}

/** Resolve only embedded pictures of this particular chartDrawing (its rIds are local). */
async function readChartPicturePaths(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  drawing: { entry: ZipEntryMeta; xml: string },
  budget: ZipReadBudget,
): Promise<ReadonlyMap<string, string> | undefined> {
  if (!drawing.xml.includes("<cdr:pic")) return undefined;
  const ids = new Set(chartDrawingPictures(drawing.xml));
  if (!ids.size) return undefined;
  const { dir, xml } = await readChartPartRels(bytes, entries, drawing.entry.name, budget);
  const paths = new Map<string, string>();
  for (const { header } of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(header, "Id");
    if (!id || !ids.has(id) || paths.has(id)) continue;
    const path = internalChartImagePath(header, dir);
    const part = path && findEntry(entries, path);
    if (part) paths.set(id, part.name);
  }
  return paths.size ? paths : undefined;
}

async function parseSingleChartAnchor(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  anchorBody: string,
  geom: ReturnType<typeof parseAnchorGeometry>,
  drawRels: Map<string, string>,
  budget: ZipReadBudget,
): Promise<{ chart?: XlsxSheetChart; warning?: string }> {
  const chartTag = /<(?:c:)?chart\b[^>]*>/.exec(anchorBody);
  if (!chartTag && (!anchorBody.includes("graphicData") || !hasSmartArt(anchorBody))) return {};
  const base = {
    ...geom,
    toCol:
      geom.toColOffPx !== undefined
        ? geom.toCol
        : Math.min(XLSX_MAX_COLS - 1, Math.max(geom.fromCol + 2, geom.toCol)),
    toRow:
      geom.toRowOffPx !== undefined
        ? geom.toRow
        : Math.min(XLSX_MAX_ROWS - 1, Math.max(geom.fromRow + 4, geom.toRow)),
  };
  if (!chartTag)
    return {
      chart: { ...base, chart: null, fallbackLabel: "Unsupported SmartArt" },
      warning: documentWarnings.xlsxSmartArt,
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
  const chartXml = await readZipEntryText(bytes, chartEntry, { budget });
  const parsed = parseOoxmlChartXml(chartXml);
  if (!parsed.series.some((s) => s.values.length > 0)) {
    const reason = parsed.warnings?.[0];
    return {
      chart: { ...base, chart: null, fallbackLabel: parsed.title || "Chart unavailable" },
      warning: reason
        ? `Chart skipped (${chartPath}): ${reason}`
        : `Unsupported or empty chart: ${chartPath}`,
    };
  }
  const drawing = await readChartUserDrawing(bytes, entries, chartEntry.name, chartXml, budget);
  if (!drawing) return { chart: { ...base, chart: parsed } };
  const pictures = await readChartPicturePaths(bytes, entries, drawing, budget);
  return { chart: { ...base, chart: attachChartUserShapes(parsed, drawing.xml, pictures) } };
}

async function collectDrawingAnchors(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  drawingPath: string,
  drawingEntry: ZipEntryMeta,
  budget: ZipReadBudget,
  theme?: ReadonlyMap<string, string>,
): Promise<{
  charts: XlsxSheetChart[];
  images: XlsxSheetImage[];
  shapes: XlsxSheetShape[];
  warnings: string[];
}> {
  const charts: XlsxSheetChart[] = [];
  const images: XlsxSheetImage[] = [];
  const shapes: XlsxSheetShape[] = [];
  const warnings: string[] = [];
  const drawParts = drawingPath.split("/");
  const drawFile = drawParts.pop() ?? "";
  const drawDir = drawParts.join("/");
  const drawRelsEntry = findEntry(entries, `${drawDir}/_rels/${drawFile}.rels`);
  const drawRels = drawRelsEntry
    ? parseSheetRels(await readZipEntryText(bytes, drawRelsEntry, { budget }), drawDir)
    : new Map<string, string>();
  const drawXml = await readZipEntryText(bytes, drawingEntry, { budget });
  const anchors: Array<{ body: string; isAbsolute: boolean }> = [
    ...matchTagBlocks(drawXml, "twoCellAnchor").map((a) => ({ body: a.body, isAbsolute: false })),
    ...matchTagBlocks(drawXml, "oneCellAnchor").map((a) => ({ body: a.body, isAbsolute: false })),
    ...matchTagBlocks(drawXml, "absoluteAnchor").map((a) => ({ body: a.body, isAbsolute: true })),
  ];
  for (const anchor of anchors) {
    const geom = parseAnchorGeometry(anchor.body, anchor.isAbsolute);
    if (!isAnchorWithinExcelBounds(geom)) {
      warnings.push(
        `Drawing object skipped: anchor position (col ${geom.fromCol + 1}..${geom.toCol + 1}, row ${geom.fromRow + 1}..${geom.toRow + 1}) exceeds Excel limits (${XLSX_MAX_COLS} cols, ${XLSX_MAX_ROWS} rows).`,
      );
      continue;
    }
    const saved = await readSavedXlsxSmartArt(
      bytes,
      entries,
      anchor.body,
      geom,
      drawRels,
      budget,
      theme,
    );
    if (saved.length) shapes.push(...saved);
    else {
      const res = await parseSingleChartAnchor(bytes, entries, anchor.body, geom, drawRels, budget);
      if (res.chart) charts.push(res.chart);
      if (res.warning) warnings.push(res.warning);
    }
    extractAnchorPicsAndShapes(
      anchor.body,
      geom,
      drawRels,
      (p) => Boolean(findEntry(entries, p)),
      images,
      shapes,
      warnings,
    );
  }
  return { charts, images, shapes, warnings };
}

/**
 * Parses embedded XLSX drawing anchors (`twoCellAnchor`, `oneCellAnchor`, `absoluteAnchor`),
 * linked OOXML chart XML, group/single images, and shapes/textboxes (#522, #670, #709, #1461, #1691, #1692).
 */
export async function parseXlsxSheetCharts(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  budget: ZipReadBudget,
  theme?: ReadonlyMap<string, string>,
): Promise<{
  charts: XlsxSheetChart[];
  images: XlsxSheetImage[];
  shapes: XlsxSheetShape[];
  warnings: string[];
}> {
  const drawingTag = matchTagBlocks(sheetXml, "drawing")[0];
  const drawingRId = drawingTag ? getXmlAttr(drawingTag.header, "r:id") : null;
  if (!drawingRId) return { charts: [], images: [], shapes: [], warnings: [] };

  const sheetParts = sheetPath.split("/");
  const sheetFile = sheetParts.pop() ?? "";
  const sheetDir = sheetParts.join("/");
  const sheetRelsEntry = findEntry(entries, `${sheetDir}/_rels/${sheetFile}.rels`);
  if (!sheetRelsEntry) return { charts: [], images: [], shapes: [], warnings: [] };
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
      shapes: [],
      warnings: [`Drawing XML missing: ${drawingPath ?? drawingRId}`],
    };
  }
  const objects = await collectDrawingAnchors(
    bytes,
    entries,
    drawingPath,
    drawingEntry,
    budget,
    theme,
  );
  if (!theme) return objects;
  return {
    ...objects,
    charts: objects.charts.map((item) =>
      item.chart ? { ...item, chart: resolveChartTheme(item.chart, theme) } : item,
    ),
  };
}
