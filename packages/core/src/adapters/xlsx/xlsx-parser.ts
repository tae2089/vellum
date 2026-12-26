import { VellumError } from "../../errors.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseConditionalFormatting } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import {
  XLSX_MAX_COLS,
  XLSX_MAX_ROWS,
  XLSX_MAX_SHEETS,
  XLSX_MAX_TOTAL_CELLS,
} from "../office-limits.js";
import { openOfficeArchive } from "../office-parse-limits.js";
import {
  parseXlsxSharedStringsWithFallback,
  tryParseXlsxSheetWithWasm,
} from "../office-wasm-helpers.js";
import {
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
  resolveXlsxColWidth,
  toBandStyle,
} from "./xlsx-cols.js";
import { applyWorkbookSheetHyperlinks, resolveWorkbookHyperlinkTargets } from "./xlsx-links.js";
import { applyWorkbookSheetExtras } from "./xlsx-objects.js";

export { colIndexToLetters, parseCellRef, resolveXlsxColWidth };

import { parseXlsxStyles, type XlsxParsedStyles } from "./xlsx-format.js";
import {
  attachXlsxBandAndViewFlags,
  parseSharedStringRuns,
  parseSheetViewFlags,
  parseXlsxCellBlock,
  recordXlsxRowMeta,
  unescapeOoxmlHex,
} from "./xlsx-rich-text.js";
import type {
  XlsxBandStyle,
  XlsxCell,
  XlsxColHiddenRange,
  XlsxHiddenSummary,
  XlsxParsedWorkbook,
  XlsxSheet,
  XlsxTextRun,
} from "./xlsx-types.js";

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
  sharedStringRuns: ReadonlyMap<number, XlsxTextRun[]>,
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
    const cell = parseXlsxCellBlock(
      c.header,
      c.body,
      rowIdx,
      nextCol,
      sharedStrings,
      styles,
      date1904,
      sharedStringRuns,
    );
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

function parseWorksheet(
  name: string,
  xml: string,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  date1904: boolean,
  sheetCap: number,
  hiddenSummary: XlsxHiddenSummary,
  sharedStringRuns: ReadonlyMap<number, XlsxTextRun[]>,
): { sheet: XlsxSheet; usedCells: number; omittedCells: number; warnings: string[] } {
  const colMeta = parseColMeta(xml, styles.xfs);
  const viewFlags = parseSheetViewFlags(xml);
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
  if (wasmSheet) {
    attachXlsxBandAndViewFlags(wasmSheet.sheet, viewFlags, colMeta);
    return wasmSheet;
  }
  const cells = new Map<string, XlsxCell>();
  const hiddenCells = new Map<string, XlsxCell>();
  const rowHeights = new Map<number, number>();
  const rowStyles = new Map<number, XlsxBandStyle>();
  const hiddenRows = new Set<number>();
  let { merges, maxRow, maxCol } = parseSheetMerges(xml, name);
  const budget = { remainingCells: sheetCap, usedCells: 0, omittedCells: 0 };
  let nextRow = 0;
  for (const rowBlock of matchTagBlocks(xml, "row")) {
    const parsedR = Number.parseInt(getXmlAttr(rowBlock.header, "r") ?? "", 10);
    const rowIdx = Number.isFinite(parsedR) && parsedR > 0 ? parsedR - 1 : nextRow;
    if (isTruthyXmlAttr(getXmlAttr(rowBlock.header, "hidden"))) {
      hiddenSummary.hiddenRowCount += 1;
      hiddenRows.add(rowIdx);
      nextRow = rowIdx + 1;
      continue;
    }
    recordXlsxRowMeta(rowBlock.header, rowIdx, styles.xfs, rowHeights, rowStyles, toBandStyle);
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
      sharedStringRuns,
    );
    nextRow = res.rowIdx + 1;
    maxRow = Math.max(maxRow, res.maxRow);
    maxCol = Math.max(maxCol, res.maxCol);
  }
  const conditionalRules = parseConditionalFormatting(xml);
  const sheet: XlsxSheet = {
    name,
    rows: Math.max(1, maxRow + 1),
    cols: Math.max(1, maxCol + 1),
    cells,
    ...(hiddenCells.size > 0 ? { hiddenCells } : {}),
    merges,
    colWidths: colMeta.widths,
    ...(rowHeights.size > 0 ? { rowHeights } : {}),
    ...(rowStyles.size > 0 ? { rowStyles } : {}),
    ...(hiddenRows.size > 0 ? { hiddenRows } : {}),
    ...(colMeta.hiddenCols.size > 0 ? { hiddenCols: colMeta.hiddenCols } : {}),
    ...(colMeta.widthRanges.length > 0 ? { colWidthRanges: colMeta.widthRanges } : {}),
    ...(colMeta.hiddenRanges.length > 0 ? { hiddenColRanges: colMeta.hiddenRanges } : {}),
    ...(conditionalRules.length > 0 ? { conditionalRules } : {}),
    ...(styles.dxfs?.length ? { dxfs: styles.dxfs } : {}),
    ...(budget.omittedCells > 0
      ? { truncatedCells: true, omittedCellCount: budget.omittedCells }
      : {}),
  };
  attachXlsxBandAndViewFlags(sheet, viewFlags, colMeta);
  return {
    usedCells: budget.usedCells,
    omittedCells: budget.omittedCells,
    warnings: collectCfWarnings(name, conditionalRules),
    sheet,
  };
}

function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

function attachDrawnObjects(
  sheet: XlsxSheet,
  drawn: Awaited<ReturnType<typeof parseXlsxSheetCharts>>,
  warnings: string[],
): void {
  if (drawn.charts.length > 0) {
    sheet.charts = drawn.charts;
    expandSheetBoundsForAnchors(sheet, drawn.charts);
  }
  if (drawn.images.length > 0) {
    sheet.images = drawn.images;
    expandSheetBoundsForAnchors(sheet, drawn.images);
  }
  if (drawn.shapes.length > 0) {
    sheet.shapes = drawn.shapes;
    expandSheetBoundsForAnchors(sheet, drawn.shapes);
  }
  warnings.push(...drawn.warnings);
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
  sharedStringRuns: ReadonlyMap<number, XlsxTextRun[]>,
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
      sharedStringRuns,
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
    await applyWorkbookSheetExtras(
      bytes,
      entries,
      sheetEntry.name,
      xml,
      parsed.sheet,
      styles.themeSlots ?? [],
      warnings,
      budget,
      wbXml,
      i,
    );
    warnings.push(...parsed.warnings);
    if (parsed.omittedCells > 0) {
      warnings.push(
        `Sheet "${name}" truncated: omitted ${parsed.omittedCells} cell(s) beyond display limit.`,
      );
    }
    const drawn = await parseXlsxSheetCharts(bytes, entries, sheetEntry.name, xml, budget);
    attachDrawnObjects(parsed.sheet, drawn, warnings);
    sheets.push(parsed.sheet);
  }
  resolveWorkbookHyperlinkTargets(sheets);
  return sheets;
}

export async function parseXlsxArchive(
  bytes: Uint8Array,
  fileName: string,
  useFallbackLimits = false,
): Promise<XlsxParsedWorkbook> {
  const { entries, budget } = openOfficeArchive(bytes, useFallbackLimits);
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
  const styles: XlsxParsedStyles = stylesXml
    ? parseXlsxStyles(stylesXml, themeXml || undefined)
    : { xfs: [], customFormats: new Map() };
  const sharedStrings = sharedXml
    ? parseXlsxSharedStringsWithFallback(sharedXml).map(unescapeOoxmlHex)
    : [];
  const sharedStringRuns = sharedXml
    ? parseSharedStringRuns(sharedXml, styles.themeSlots, styles.indexedColors)
    : new Map();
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
        sharedStringRuns,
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
