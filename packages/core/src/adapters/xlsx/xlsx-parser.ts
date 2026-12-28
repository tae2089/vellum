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
import {
  accountSheetCellChars,
  buildInternedSharedStrings,
  consumeXlsxCellChars,
  createXlsxCharBudget,
  readWorkbookMediaEntries,
  resolveSheetRowIndex,
  type XlsxCharBudget,
  type XlsxParseLimitOptions,
} from "./xlsx-caps.js";
import { chartTheme } from "./xlsx-cell/chart-theme.js";
import { parseXlsxSheetCharts } from "./xlsx-charts.js";
import {
  addDefaultBandStyle,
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
import { attachDrawnObjectsToSheet } from "./xlsx-layout.js";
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
import { applyStoredRowSizes } from "./xlsx-rows.js";
import { resolveWorkbookSparklines } from "./xlsx-sparkline.js";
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
  name: string,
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
  charBudget: XlsxCharBudget,
): { rowIdx: number; maxRow: number; maxCol: number } {
  const rowIdx = resolveSheetRowIndex(rowBlock.header, nextRow, getXmlAttr, XLSX_MAX_ROWS);
  let maxRow = 0;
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
      charBudget.formattedSharedCache,
    );
    if (cell.row >= XLSX_MAX_ROWS || cell.col >= XLSX_MAX_COLS) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `XLSX cell "${cell.ref}" exceeds Excel row/column limits.`,
      );
    }
    consumeXlsxCellChars(charBudget, cell.value.length, name);
    nextCol = cell.col + 1;
    // Hidden-column cells still count toward the sheet/workbook cell cap (#1392).
    budget.remainingCells -= 1;
    budget.usedCells += 1;
    if (isColHidden(hiddenCols, hiddenRanges, cell.col)) {
      hiddenCells.set(`${cell.row}:${cell.col}`, cell);
      continue;
    }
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
  charBudget: XlsxCharBudget,
): { sheet: XlsxSheet; usedCells: number; omittedCells: number; warnings: string[] } {
  const colMeta = parseColMeta(xml, styles.xfs);
  addDefaultBandStyle(colMeta.colStyleRanges, styles.xfs[0]);
  const viewFlags = parseSheetViewFlags(xml, styles.indexedColors);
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
    accountSheetCellChars(wasmSheet.sheet, charBudget);
    attachXlsxBandAndViewFlags(wasmSheet.sheet, viewFlags, colMeta);
    applyStoredRowSizes(wasmSheet.sheet, xml, hiddenSummary);
    return wasmSheet;
  }
  const cells = new Map<string, XlsxCell>();
  const hiddenCells = new Map<string, XlsxCell>();
  const rowHeights = new Map<number, number>();
  const rowStyles = new Map<number, XlsxBandStyle>();
  const mergeRes = parseSheetMerges(xml, name);
  let { merges, maxRow, maxCol } = mergeRes;
  const budget = { remainingCells: sheetCap, usedCells: 0, omittedCells: 0 };
  let nextRow = 0;
  for (const rowBlock of matchTagBlocks(xml, "row")) {
    const parsedR = Number.parseInt(getXmlAttr(rowBlock.header, "r") ?? "", 10);
    const rowIdx = Number.isFinite(parsedR) && parsedR > 0 ? parsedR - 1 : nextRow;
    if (isTruthyXmlAttr(getXmlAttr(rowBlock.header, "hidden"))) {
      nextRow = rowIdx + 1;
      continue;
    }
    recordXlsxRowMeta(rowBlock.header, rowIdx, styles.xfs, rowHeights, rowStyles, toBandStyle);
    const res = parseWorksheetCells(
      name,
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
      charBudget,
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
    ...(colMeta.hiddenCols.size > 0 ? { hiddenCols: colMeta.hiddenCols } : {}),
    ...(colMeta.widthRanges.length > 0 ? { colWidthRanges: colMeta.widthRanges } : {}),
    ...(colMeta.hiddenRanges.length > 0 ? { hiddenColRanges: colMeta.hiddenRanges } : {}),
    ...(conditionalRules.length > 0 ? { conditionalRules } : {}),
    ...(styles.dxfs?.length ? { dxfs: styles.dxfs, date1904 } : {}),
    ...(budget.omittedCells > 0
      ? { truncatedCells: true, omittedCellCount: budget.omittedCells }
      : {}),
  };
  attachXlsxBandAndViewFlags(sheet, viewFlags, colMeta);
  applyStoredRowSizes(sheet, xml, hiddenSummary);
  return {
    usedCells: budget.usedCells,
    omittedCells: budget.omittedCells,
    warnings: [...mergeRes.warnings, ...collectCfWarnings(name, conditionalRules)],
    sheet,
  };
}

function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  return entries.find((e) => e.name.toLowerCase() === target.toLowerCase());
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
  charBudget: XlsxCharBudget,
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
      charBudget,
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
    if (styles.tableStyles) parsed.sheet.tableStyles = styles.tableStyles;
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
    );
    warnings.push(...parsed.warnings);
    if (parsed.omittedCells > 0) {
      warnings.push(
        `Sheet "${name}" truncated: omitted ${parsed.omittedCells} cell(s) beyond display limit.`,
      );
    }
    const theme = chartTheme(styles.themeSlots);
    const drawn = await parseXlsxSheetCharts(bytes, entries, sheetEntry.name, xml, budget, theme);
    attachDrawnObjectsToSheet(parsed.sheet, drawn, warnings, expandSheetBoundsForAnchors);
    sheets.push(parsed.sheet);
  }
  resolveWorkbookHyperlinkTargets(sheets, wbXml);
  resolveWorkbookSparklines(sheets, wbXml, warnings);
  return sheets;
}

export async function parseXlsxArchive(
  bytes: Uint8Array,
  fileName: string,
  useFallbackLimits = false,
  limitOptions?: XlsxParseLimitOptions,
): Promise<XlsxParsedWorkbook> {
  const { entries, budget } = openOfficeArchive(bytes, useFallbackLimits);
  const charBudget = createXlsxCharBudget(limitOptions);
  const title = fileName.replace(/\.xlsx$/i, "") || "Workbook";
  const media = await readWorkbookMediaEntries(entries, (entry) =>
    readZipEntryBytes(bytes, entry, { budget }),
  );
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
  const sharedStrings = buildInternedSharedStrings(
    sharedXml,
    parseXlsxSharedStringsWithFallback,
    unescapeOoxmlHex,
    charBudget,
  );
  const sharedStringRuns = sharedXml
    ? parseSharedStringRuns(sharedXml, styles.themeSlots, styles.indexedColors)
    : new Map();
  const rels = relsXml ? parseWorkbookRels(relsXml) : new Map();
  const hiddenSummary: XlsxHiddenSummary = {
    hiddenSheets: [],
    hiddenRowCount: 0,
    hiddenColCount: 0,
  };
  const warnings: string[] = [...(styles.warnings ?? [])];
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
        charBudget,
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
    ...(sharedStrings.length > 0 ? { sharedStrings } : {}),
    ...(media.size > 0 ? { media } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
