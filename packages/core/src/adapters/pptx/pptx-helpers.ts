import { VellumError } from "../../errors.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { ZipEntryMeta } from "../office-zip.js";
import {
  type PptxRichTableCell,
  parsePptxTableCellMargins,
  parsePptxTableCellParagraphs,
} from "./pptx-table-cell.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type {
  PptxTable,
  PptxTableBorderSide,
  PptxTableBorders,
  PptxTableCell,
} from "./pptx-types.js";

const EMU_PER_PT = 12700;
const DEFAULT_SLIDE_W_PT = 720;
const DEFAULT_SLIDE_H_PT = 405;

export const PPTX_MAX_SLIDES = 512;
export const PPTX_MAX_TABLE_CELLS = 10_000;

export interface CollectSlidePathsOptions {
  maxSlides?: number;
  onDuplicate?: (target: string, rId: string | null) => void;
}

/** Clamps a PPTX table colSpan/rowSpan to remaining columns/rows from `index` (#1389). */
export function clampPptxTableSpan(
  rawSpan: number | undefined,
  index: number,
  total: number,
): number {
  const remaining = Math.max(1, total - Math.max(0, index));
  if (rawSpan === undefined || !Number.isFinite(rawSpan)) return 1;
  const intSpan = Math.trunc(rawSpan);
  if (intSpan <= 1) return 1;
  return Math.min(intSpan, remaining);
}

export function emuToPt(raw: string | null, fallback = 0): number {
  if (!raw) return fallback;
  const val = Number.parseFloat(raw);
  return Number.isFinite(val) ? val / EMU_PER_PT : fallback;
}

export function normalizeZipPath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const part of `${base}/${target}`.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

export function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

export function parseSlideSize(presXml: string): { width: number; height: number } {
  const sldSz = matchTagBlocks(presXml, "p:sldSz")[0];
  if (!sldSz) return { width: DEFAULT_SLIDE_W_PT, height: DEFAULT_SLIDE_H_PT };
  return {
    width: Math.max(200, emuToPt(getXmlAttr(sldSz.header, "cx"), DEFAULT_SLIDE_W_PT)),
    height: Math.max(150, emuToPt(getXmlAttr(sldSz.header, "cy"), DEFAULT_SLIDE_H_PT)),
  };
}

function assertSlideLimit(count: number, maxSlides: number): void {
  if (count > maxSlides) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `PPTX slide count (${count}) exceeds safety limit (${maxSlides}).`,
      { details: { slideCount: count, limit: maxSlides } },
    );
  }
}

function normalizeSlideTargetKey(target: string): string {
  const cleaned = target.replace(/\\/g, "/").replace(/^\/+/, "");
  return normalizeZipPath("", cleaned).toLowerCase();
}

export function collectSlidePaths(
  presXml: string,
  presRels: Map<string, string>,
  entries: ZipEntryMeta[],
  options?: CollectSlidePathsOptions,
): string[] {
  const maxSlides = options?.maxSlides ?? PPTX_MAX_SLIDES;
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const sldId of matchTagBlocks(presXml, "p:sldId")) {
    const rId = getXmlAttr(sldId.header, "r:id");
    const target = rId ? presRels.get(rId) : undefined;
    if (!target) continue;
    const key = normalizeSlideTargetKey(target);
    if (seen.has(key)) {
      options?.onDuplicate?.(target, rId);
      continue;
    }
    assertSlideLimit(paths.length + 1, maxSlides);
    seen.add(key);
    paths.push(target);
  }
  if (paths.length > 0) return paths;
  const fallback = entries
    .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const name of fallback) {
    const key = normalizeSlideTargetKey(name);
    if (seen.has(key)) {
      options?.onDuplicate?.(name, null);
      continue;
    }
    assertSlideLimit(paths.length + 1, maxSlides);
    seen.add(key);
    paths.push(name);
  }
  return paths;
}

export function collectSlidePathsWithCount(
  presXml: string,
  presRels: Map<string, string>,
  entries: ZipEntryMeta[],
  maxSlides = PPTX_MAX_SLIDES,
): { slidePaths: string[]; duplicateCount: number } {
  let duplicateCount = 0;
  const slidePaths = collectSlidePaths(presXml, presRels, entries, {
    maxSlides,
    onDuplicate: () => {
      duplicateCount += 1;
    },
  });
  return { slidePaths, duplicateCount };
}

function isBoolAttrTrue(header: string, name: string): boolean {
  const val = getXmlAttr(header, name)?.toLowerCase();
  return val === "1" || val === "true";
}

const FALLBACK_THEME: PptxThemeColors = new Map<string, string>([
  ["dk1", "#000000"],
  ["lt1", "#ffffff"],
  ["dk2", "#1f2937"],
  ["lt2", "#f3f4f6"],
  ["accent1", "#2563eb"],
  ["accent2", "#16a34a"],
  ["accent3", "#d97706"],
  ["accent4", "#7c3aed"],
  ["accent5", "#0891b2"],
  ["accent6", "#dc2626"],
  ["hlink", "#2563eb"],
  ["folHlink", "#7c3aed"],
]);

function parseOneCellBorder(
  tcPrBody: string,
  tag: string,
  palette: PptxThemeColors,
): PptxTableBorderSide | null | undefined {
  const ln = matchTagBlocks(tcPrBody, tag)[0];
  if (!ln) return undefined;
  if (matchTagBlocks(ln.body, "a:noFill").length > 0) return null;
  const solid = matchTagBlocks(ln.body, "a:solidFill")[0];
  const color = solid ? resolveDrawingColor(solid.body, palette) : null;
  const w = emuToPt(getXmlAttr(ln.header, "w"), 0);
  if (!color && w <= 0) return undefined;
  return { color: color ?? "#cbd5e1", width: w > 0 ? Math.max(0.5, w) : 0.75 };
}

function parseCellBorders(tcPrBody: string, theme?: PptxThemeColors): PptxTableBorders | undefined {
  const palette = theme ?? FALLBACK_THEME;
  const left = parseOneCellBorder(tcPrBody, "a:lnL", palette);
  const right = parseOneCellBorder(tcPrBody, "a:lnR", palette);
  const top = parseOneCellBorder(tcPrBody, "a:lnT", palette);
  const bottom = parseOneCellBorder(tcPrBody, "a:lnB", palette);
  if (left === undefined && right === undefined && top === undefined && bottom === undefined) {
    return undefined;
  }
  return {
    ...(left !== undefined ? { left } : {}),
    ...(right !== undefined ? { right } : {}),
    ...(top !== undefined ? { top } : {}),
    ...(bottom !== undefined ? { bottom } : {}),
  };
}

function parseBoolFlag(raw: string | null): boolean | undefined {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return undefined;
}

function mapParaAlign(algn: string | null): PptxTableCell["align"] {
  if (algn === "ctr") return "center";
  if (algn === "r") return "right";
  if (algn === "l") return "left";
  return undefined;
}

function parseCellRunProps(
  tcBody: string,
  theme?: PptxThemeColors,
): Pick<PptxTableCell, "fontSize" | "bold" | "italic" | "color" | "align"> {
  const pPr = matchTagBlocks(tcBody, "a:pPr")[0];
  const align = mapParaAlign(pPr ? getXmlAttr(pPr.header, "algn") : null);
  const rPr = matchTagBlocks(tcBody, "a:rPr")[0];
  if (!rPr) return align ? { align } : {};
  const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
  const bold = parseBoolFlag(getXmlAttr(rPr.header, "b"));
  const italic = parseBoolFlag(getXmlAttr(rPr.header, "i"));
  const solid = matchTagBlocks(rPr.body, "a:solidFill")[0];
  const color = solid && theme ? resolveDrawingColor(solid.body, theme) : null;
  return {
    ...(align ? { align } : {}),
    ...(sz > 0 ? { fontSize: sz / 100 } : {}),
    ...(bold !== undefined ? { bold } : {}),
    ...(italic !== undefined ? { italic } : {}),
    ...(color ? { color } : {}),
  };
}

function parseCellLayoutAttrs(tcPrHeader: string): Pick<PptxTableCell, "anchor" | "vert"> {
  const rawAnchor = getXmlAttr(tcPrHeader, "anchor");
  const anchor =
    rawAnchor === "t" || rawAnchor === "ctr" || rawAnchor === "b" ? rawAnchor : undefined;
  const rawVert = getXmlAttr(tcPrHeader, "vert");
  const vert = rawVert && rawVert !== "horz" ? rawVert : undefined;
  return { ...(anchor ? { anchor } : {}), ...(vert ? { vert } : {}) };
}

function parseCellMergeAttrs(
  header: string,
): Pick<PptxTableCell, "colSpan" | "rowSpan" | "hMerge" | "vMerge"> {
  const gridSpan = Number.parseInt(getXmlAttr(header, "gridSpan") ?? "1", 10);
  const rowSpan = Number.parseInt(getXmlAttr(header, "rowSpan") ?? "1", 10);
  const hMerge = isBoolAttrTrue(header, "hMerge");
  const vMerge = isBoolAttrTrue(header, "vMerge");
  return {
    ...(Number.isFinite(gridSpan) && gridSpan > 1 ? { colSpan: gridSpan } : {}),
    ...(Number.isFinite(rowSpan) && rowSpan > 1 ? { rowSpan } : {}),
    ...(hMerge ? { hMerge: true } : {}),
    ...(vMerge ? { vMerge: true } : {}),
  };
}

function parseTableCellMeta(
  header: string,
  body: string,
  theme?: PptxThemeColors,
): PptxRichTableCell {
  const palette = theme ?? FALLBACK_THEME;
  const content = parsePptxTableCellParagraphs(body, palette);
  const tcPrBlock = matchTagBlocks(body, "a:tcPr")[0];
  const tcPr = tcPrBlock?.body ?? "";
  const insets = parsePptxTableCellMargins(tcPrBlock?.header ?? "");
  const directNodes = matchBalancedTags(tcPr, [
    "a:lnL",
    "a:lnR",
    "a:lnT",
    "a:lnB",
    "a:lnTlToBr",
    "a:lnBlToTr",
    "a:solidFill",
  ]);
  const fillBlock = directNodes.find((n) => n.tag === "a:solidFill");
  const fillColor = fillBlock && theme ? resolveDrawingColor(fillBlock.body, theme) : null;
  const borders = parseCellBorders(tcPr, theme);
  const firstBorder =
    borders?.left ?? borders?.right ?? borders?.top ?? borders?.bottom ?? undefined;
  return {
    text: content.text,
    ...(content.paragraphs.length > 0
      ? { paragraphs: content.paragraphs, runOverrides: content.runOverrides }
      : {}),
    ...(insets ? { insets } : {}),
    ...parseCellRunProps(body, theme),
    ...parseCellLayoutAttrs(tcPrBlock?.header ?? ""),
    ...(fillColor ? { fillColor } : {}),
    ...(firstBorder ? { borderColor: firstBorder.color, borderWidth: firstBorder.width } : {}),
    ...(borders ? { borders } : {}),
    ...parseCellMergeAttrs(header),
  };
}

function assertTableCellLimit(count: number): void {
  if (count > PPTX_MAX_TABLE_CELLS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `PPTX table cell count (${count}) exceeds safety limit (${PPTX_MAX_TABLE_CELLS}).`,
      { details: { cellCount: count, limit: PPTX_MAX_TABLE_CELLS } },
    );
  }
}

function clampSingleCellSpans(
  cell: PptxTableCell,
  r: number,
  c: number,
  rowCount: number,
  colCount: number,
): void {
  if (cell.colSpan !== undefined) {
    const clamped = clampPptxTableSpan(cell.colSpan, c, colCount);
    if (clamped > 1) cell.colSpan = clamped;
    else delete cell.colSpan;
  }
  if (cell.rowSpan !== undefined) {
    const clamped = clampPptxTableSpan(cell.rowSpan, r, rowCount);
    if (clamped > 1) cell.rowSpan = clamped;
    else delete cell.rowSpan;
  }
}

function clampTableCellSpans(cellsMatrix: PptxTableCell[][], colCount: number): void {
  const rowCount = cellsMatrix.length;
  for (let r = 0; r < rowCount; r++) {
    const row = cellsMatrix[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (cell) clampSingleCellSpans(cell, r, c, rowCount, colCount);
    }
  }
}

function tableStyleFlags(header: string) {
  const flags: Partial<PptxTable> = {};
  for (const key of [
    "firstRow",
    "bandRow",
    "firstCol",
    "lastCol",
    "lastRow",
    "bandCol",
    "rtl",
  ] as const) {
    if (isBoolAttrTrue(header, key)) flags[key] = true;
  }
  return flags;
}

export function parseGraphicTable(
  frameXml: string,
  box: { x: number; y: number; width: number; height: number },
  theme?: PptxThemeColors,
): PptxTable | null {
  const tbl = matchTagBlocks(frameXml, "a:tbl")[0];
  if (!tbl) return null;
  const tblPr = matchTagBlocks(tbl.body, "a:tblPr")[0];
  const styleIdBlock = tblPr ? matchTagBlocks(tblPr.body, "a:tableStyleId")[0] : undefined;
  const tableStyleId = styleIdBlock ? decodeXmlEntities(styleIdBlock.body.trim()) : undefined;
  const grid = matchTagBlocks(tbl.body, "a:tblGrid")[0];
  const gridCols = grid ? matchTagBlocks(grid.body, "a:gridCol") : [];
  assertTableCellLimit(gridCols.length);
  const colWidths = gridCols.map((c) => emuToPt(getXmlAttr(c.header, "w"), 0));
  const trBlocks = matchTagBlocks(tbl.body, "a:tr");
  assertTableCellLimit(trBlocks.length);
  const rows: string[][] = [];
  const cellsMatrix: PptxTableCell[][] = [];
  const rowHeights: number[] = [];
  let totalParsedCells = 0;
  for (const tr of trBlocks) {
    rowHeights.push(emuToPt(getXmlAttr(tr.header, "h"), 0));
    const tcBlocks = matchTagBlocks(tr.body, "a:tc");
    totalParsedCells += tcBlocks.length;
    assertTableCellLimit(totalParsedCells);
    const parsedCells = tcBlocks.map((tc) => parseTableCellMeta(tc.header, tc.body, theme));
    if (parsedCells.length > 0) {
      rows.push(parsedCells.map((c) => c.text));
      cellsMatrix.push(parsedCells);
    }
  }
  if (rows.length === 0) return null;
  let colCount = Math.max(1, colWidths.length);
  for (const row of rows) {
    if (row.length > colCount) colCount = row.length;
  }
  assertTableCellLimit(rows.length * colCount);
  clampTableCellSpans(cellsMatrix, colCount);
  return {
    ...box,
    rows,
    cells: cellsMatrix,
    ...tableStyleFlags(tblPr?.header ?? ""),
    ...(tableStyleId ? { tableStyleId } : {}),
    ...(colWidths.some((w) => w > 0) ? { colWidths } : {}),
    ...(rowHeights.some((h) => h > 0) ? { rowHeights } : {}),
  };
}
