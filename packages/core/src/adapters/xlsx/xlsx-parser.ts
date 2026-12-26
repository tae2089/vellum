import { VellumError } from "../../errors.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseConditionalFormatting } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import {
  XLSX_MAX_COLS,
  XLSX_MAX_ROWS,
  XLSX_MAX_SHEETS,
  XLSX_MAX_TOTAL_CELLS,
} from "../office-limits.js";
import {
  parseXlsxSharedStringsWithFallback,
  tryParseXlsxSheetWithWasm,
} from "../office-wasm-helpers.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { parseXlsxSheetCharts } from "./xlsx-charts.js";
import {
  colIndexToLetters,
  collectCfWarnings,
  expandSheetBoundsForAnchors,
  isColHidden,
  isTruthyXmlAttr,
  parseCellRef,
  parseColMeta,
  parseSheetMerges,
  parseWorkbookRels,
  pickCellStyleProps,
  resolveCellValue,
  resolveXlsxColWidth,
} from "./xlsx-cols.js";
import { applyWorkbookSheetHyperlinks, resolveWorkbookHyperlinkTargets } from "./xlsx-links.js";

export { colIndexToLetters, parseCellRef, resolveXlsxColWidth };

import { formatXlsxNumber, parseXlsxStyles, type XlsxParsedStyles } from "./xlsx-format.js";
import { parseIsoDateToSerial } from "./xlsx-numfmt-date.js";
import type {
  XlsxCell,
  XlsxCellRawType,
  XlsxColHiddenRange,
  XlsxHiddenSummary,
  XlsxParsedWorkbook,
  XlsxSheet,
} from "./xlsx-types.js";

function parseCellBlock(
  header: string,
  body: string,
  fallbackRow: number,
  fallbackCol: number,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  date1904: boolean,
): XlsxCell {
  const refAttr = getXmlAttr(header, "r") ?? `${colIndexToLetters(fallbackCol)}${fallbackRow + 1}`;
  const { row, col } = parseCellRef(refAttr);
  const tAttr = getXmlAttr(header, "t");
  const rawType: XlsxCellRawType =
    tAttr === "s" || tAttr === "b" || tAttr === "str" || tAttr === "inlineStr" || tAttr === "d"
      ? tAttr
      : "n";
  const sAttr = Number.parseInt(getXmlAttr(header, "s") ?? "-1", 10);
  const style = sAttr >= 0 ? styles.xfs[sAttr] : undefined;
  const formulaBlock = matchTagBlocks(body, "f")[0];
  const rawValue = resolveCellValue(rawType, body, sharedStrings);
  const dateSerial = rawType === "d" ? parseIsoDateToSerial(rawValue, date1904) : null;
  const rawNumeric =
    rawType === "n" && rawValue ? Number(rawValue) : dateSerial !== null ? dateSerial : Number.NaN;
  const value =
    rawType === "n"
      ? formatXlsxNumber(rawValue, style?.numFmtId, styles.customFormats, date1904)
      : dateSerial !== null
        ? formatXlsxNumber(
            String(dateSerial),
            style?.numFmtId ?? 14,
            styles.customFormats,
            date1904,
          )
        : rawValue;
  return {
    row,
    col,
    ref: refAttr,
    value,
    rawType,
    ...(Number.isFinite(rawNumeric) ? { rawNumericValue: rawNumeric } : {}),
    ...(formulaBlock ? { formula: decodeXmlEntities(formulaBlock.body.trim()) } : {}),
    ...pickCellStyleProps(style),
  };
}

function parseWorksheetCells(
  rowBlock: { header: string; body: string },
  nextRow: number,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  date1904: boolean,
  hiddenCols: ReadonlySet<number>,
  hiddenRanges: readonly XlsxColHiddenRange[],
  budget: { remainingCells: number; usedCells: number; omittedCells: number },
  cells: Map<string, XlsxCell>,
  hiddenCells: Map<string, XlsxCell>,
): { rowIdx: number; maxRow: number; maxCol: number } {
  const rowIdxAttr = getXmlAttr(rowBlock.header, "r");
  const parsedRow = rowIdxAttr ? Number.parseInt(rowIdxAttr, 10) : Number.NaN;
  const rowIdx = Number.isFinite(parsedRow) && parsedRow > 0 ? parsedRow - 1 : nextRow;
  if (rowIdx >= XLSX_MAX_ROWS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX row index (${rowIdx + 1}) exceeds Excel limit (${XLSX_MAX_ROWS}).`,
    );
  }
  let maxRow = rowIdx;
  let maxCol = 0;
  let nextCol = 0;
  for (const c of matchTagBlocks(rowBlock.body, "c")) {
    if (budget.remainingCells <= 0) {
      budget.omittedCells += 1;
      continue;
    }
    const cell = parseCellBlock(c.header, c.body, rowIdx, nextCol, sharedStrings, styles, date1904);
    if (cell.row >= XLSX_MAX_ROWS || cell.col >= XLSX_MAX_COLS) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `XLSX cell "${cell.ref}" exceeds Excel row/column limits.`,
      );
    }
    nextCol = cell.col + 1;
    if (isColHidden(hiddenCols, hiddenRanges, cell.col)) {
      hiddenCells.set(`${cell.row}:${cell.col}`, cell);
      continue;
    }
    budget.remainingCells -= 1;
    budget.usedCells += 1;
    cells.set(`${cell.row}:${cell.col}`, cell);
    maxRow = Math.max(maxRow, cell.row);
    maxCol = Math.max(maxCol, cell.col);
  }
  return { rowIdx, maxRow, maxCol };
}

function resolveRowIndex(header: string, fallback: number): number {
  const rAttr = getXmlAttr(header, "r");
  const parsedR = rAttr ? Number.parseInt(rAttr, 10) : Number.NaN;
  return Number.isFinite(parsedR) && parsedR > 0 ? parsedR - 1 : fallback;
}

function parseWorksheet(
  name: string,
  xml: string,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  date1904: boolean,
  sheetCap: number,
  hiddenSummary: XlsxHiddenSummary,
): { sheet: XlsxSheet; usedCells: number; omittedCells: number; warnings: string[] } {
  const colMeta = parseColMeta(xml);
  hiddenSummary.hiddenColCount += colMeta.hiddenColCount;
  const wasmSheet = tryParseXlsxSheetWithWasm(
    name,
    xml,
    sharedStrings,
    styles,
    date1904,
    sheetCap,
    colMeta,
    hiddenSummary,
  );
  if (wasmSheet) return wasmSheet;
  const cells = new Map<string, XlsxCell>();
  const hiddenCells = new Map<string, XlsxCell>();
  const rowHeights = new Map<number, number>();
  const hiddenRows = new Set<number>();
  let { merges, maxRow, maxCol } = parseSheetMerges(xml, name);
  const budget = { remainingCells: sheetCap, usedCells: 0, omittedCells: 0 };
  let nextRow = 0;
  for (const rowBlock of matchTagBlocks(xml, "row")) {
    const rowIdx = resolveRowIndex(rowBlock.header, nextRow);
    if (isTruthyXmlAttr(getXmlAttr(rowBlock.header, "hidden"))) {
      hiddenSummary.hiddenRowCount += 1;
      hiddenRows.add(rowIdx);
      nextRow = rowIdx + 1;
      continue;
    }
    const htAttr = Number.parseFloat(getXmlAttr(rowBlock.header, "ht") ?? "");
    if (Number.isFinite(htAttr) && htAttr > 0)
      rowHeights.set(rowIdx, Math.max(16, Math.round(htAttr * 1.333)));
    const res = parseWorksheetCells(
      rowBlock,
      nextRow,
      sharedStrings,
      styles,
      date1904,
      colMeta.hiddenCols,
      colMeta.hiddenRanges,
      budget,
      cells,
      hiddenCells,
    );
    nextRow = res.rowIdx + 1;
    maxRow = Math.max(maxRow, res.maxRow);
    maxCol = Math.max(maxCol, res.maxCol);
  }
  const conditionalRules = parseConditionalFormatting(xml);
  return {
    usedCells: budget.usedCells,
    omittedCells: budget.omittedCells,
    warnings: collectCfWarnings(name, conditionalRules),
    sheet: {
      name,
      rows: Math.max(1, maxRow + 1),
      cols: Math.max(1, maxCol + 1),
      cells,
      ...(hiddenCells.size > 0 ? { hiddenCells } : {}),
      merges,
      colWidths: colMeta.widths,
      ...(rowHeights.size > 0 ? { rowHeights } : {}),
      ...(hiddenRows.size > 0 ? { hiddenRows } : {}),
      ...(colMeta.hiddenCols.size > 0 ? { hiddenCols: colMeta.hiddenCols } : {}),
      ...(colMeta.widthRanges.length > 0 ? { colWidthRanges: colMeta.widthRanges } : {}),
      ...(colMeta.hiddenRanges.length > 0 ? { hiddenColRanges: colMeta.hiddenRanges } : {}),
      ...(conditionalRules.length > 0 ? { conditionalRules } : {}),
      ...(styles.dxfs?.length ? { dxfs: styles.dxfs } : {}),
      ...(budget.omittedCells > 0
        ? { truncatedCells: true, omittedCellCount: budget.omittedCells }
        : {}),
    },
  };
}

function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

async function loadWorkbookSheets(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  wbXml: string,
  rels: Map<string, string>,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  hiddenSummary: XlsxHiddenSummary,
  warnings: string[],
  budget: ZipReadBudget,
): Promise<XlsxSheet[]> {
  const sheetTags = matchTagBlocks(wbXml, "sheet");
  if (sheetTags.length > XLSX_MAX_SHEETS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX sheet count (${sheetTags.length}) exceeds limit (${XLSX_MAX_SHEETS}).`,
    );
  }
  const visibleTags = sheetTags.filter((tag, i) => {
    const state = (getXmlAttr(tag.header, "state") ?? "visible").trim().toLowerCase();
    if (state === "hidden" || state === "veryhidden") {
      hiddenSummary.hiddenSheets.push(getXmlAttr(tag.header, "name") ?? `Sheet${i + 1}`);
      return false;
    }
    return true;
  });
  const minPerSheet = Math.floor(XLSX_MAX_TOTAL_CELLS / Math.max(1, visibleTags.length));
  let remainingTotal = XLSX_MAX_TOTAL_CELLS;
  const sheets: XlsxSheet[] = [];

  const wbPr = matchTagBlocks(wbXml, "workbookPr")[0];
  const date1904 = wbPr ? isTruthyXmlAttr(getXmlAttr(wbPr.header, "date1904")) : false;
  for (let i = 0; i < visibleTags.length; i++) {
    const tag = visibleTags[i];
    if (!tag) continue;
    const name = getXmlAttr(tag.header, "name") ?? `Sheet${i + 1}`;
    const rId = getXmlAttr(tag.header, "r:id") ?? "";
    const sheetPath = rels.get(rId) ?? `xl/worksheets/sheet${i + 1}.xml`;
    const sheetEntry = findEntry(entries, sheetPath);
    if (!sheetEntry) continue;
    const xml = await readZipEntryText(bytes, sheetEntry, { budget });
    const reserve = minPerSheet * (visibleTags.length - 1 - i);
    const sheetCap = Math.max(1, remainingTotal - reserve);
    const parsed = parseWorksheet(
      name,
      xml,
      sharedStrings,
      styles,
      date1904,
      sheetCap,
      hiddenSummary,
    );
    remainingTotal = Math.max(0, remainingTotal - parsed.usedCells);
    await applyWorkbookSheetHyperlinks(
      bytes,
      entries,
      sheetEntry.name,
      xml,
      parsed.sheet.cells,
      budget,
    );
    warnings.push(...parsed.warnings);
    if (parsed.omittedCells > 0) {
      warnings.push(
        `Sheet "${name}" truncated: omitted ${parsed.omittedCells} cell(s) beyond display limit.`,
      );
    }
    const {
      charts,
      images,
      warnings: chartWarnings,
    } = await parseXlsxSheetCharts(bytes, entries, sheetEntry.name, xml, budget);
    if (charts.length > 0) {
      parsed.sheet.charts = charts;
      expandSheetBoundsForAnchors(parsed.sheet, charts);
    }
    if (images.length > 0) {
      parsed.sheet.images = images;
      expandSheetBoundsForAnchors(parsed.sheet, images);
    }
    warnings.push(...chartWarnings);
    sheets.push(parsed.sheet);
  }
  resolveWorkbookHyperlinkTargets(sheets);
  return sheets;
}

export async function parseXlsxArchive(
  bytes: Uint8Array,
  fileName: string,
): Promise<XlsxParsedWorkbook> {
  const entries = listZipEntries(bytes);
  const budget = createZipReadBudget();
  const title = fileName.replace(/\.xlsx$/i, "") || "Workbook";
  const media = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.name.toLowerCase().startsWith("xl/media/")) {
      media.set(entry.name, await readZipEntryBytes(bytes, entry, { budget }));
    }
  }
  const sharedEntry = findEntry(entries, "xl/sharedStrings.xml");
  const stylesEntry = findEntry(entries, "xl/styles.xml");
  const themeEntry = findEntry(entries, "xl/theme/theme1.xml");
  const relsEntry = findEntry(entries, "xl/_rels/workbook.xml.rels");
  const wbEntry = findEntry(entries, "xl/workbook.xml");
  const readEntry = (e: ZipEntryMeta | undefined) =>
    e ? readZipEntryText(bytes, e, { budget }) : Promise.resolve("");
  const [sharedXml, stylesXml, themeXml, relsXml, wbXml] = await Promise.all([
    readEntry(sharedEntry),
    readEntry(stylesEntry),
    readEntry(themeEntry),
    readEntry(relsEntry),
    readEntry(wbEntry),
  ]);
  const sharedStrings = sharedXml ? parseXlsxSharedStringsWithFallback(sharedXml) : [];
  const styles: XlsxParsedStyles = stylesXml
    ? parseXlsxStyles(stylesXml, themeXml || undefined)
    : { xfs: [], customFormats: new Map() };
  const rels = relsXml ? parseWorkbookRels(relsXml) : new Map();
  const hiddenSummary: XlsxHiddenSummary = {
    hiddenSheets: [],
    hiddenRowCount: 0,
    hiddenColCount: 0,
  };
  const warnings: string[] = [];
  const sheets = wbXml
    ? await loadWorkbookSheets(
        bytes,
        entries,
        wbXml,
        rels,
        sharedStrings,
        styles,
        hiddenSummary,
        warnings,
        budget,
      )
    : [];
  const lowerMedia = new Map<string, Uint8Array>();
  for (const [k, v] of media) lowerMedia.set(k.toLowerCase(), v);
  const imagePaths = sheets.flatMap((s) =>
    (s.images ?? []).map((img) => img.mediaPath.toLowerCase()),
  );
  warnings.push(...collectUnrenderableMediaWarnings(imagePaths, lowerMedia));
  return {
    title,
    sheets,
    hiddenSummary,
    ...(media.size > 0 ? { media } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
