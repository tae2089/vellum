import { VellumError } from "../../errors.js";
import { computeFilledPageRanges } from "./xlsx-page-ranges.js";
import type { XlsxCell, XlsxColHiddenRange, XlsxSheet } from "./xlsx-types.js";

/** Document-wide cap on total materialized cell characters across all sheets (#1281). */
export const XLSX_MAX_TOTAL_CELL_CHARS = 10_000_000;

/** Document-wide cap on unique characters stored in `xl/sharedStrings.xml` (#1281). */
export const XLSX_MAX_SHARED_STRINGS_CHARS = 10_000_000;

/** Document-wide cap on paginated sheet pages across all sheets (#1688). */
export const XLSX_MAX_TOTAL_PAGES = 2_000;

/** Document-wide cap on total layout work units across all sheets (#1688). */
export const XLSX_MAX_TOTAL_LAYOUT_WORK = 2_000_000;

export interface XlsxParseLimitOptions {
  maxTotalCellChars?: number;
  maxSharedStringsChars?: number;
}

export interface XlsxLayoutLimitOptions {
  maxTotalPages?: number;
  maxTotalLayoutWork?: number;
}

export interface XlsxCharBudget {
  usedChars: number;
  readonly maxChars: number;
  uniqueSharedStringChars: number;
  readonly maxSharedStringChars: number;
  readonly formattedSharedCache: Map<string, { text: string; color?: string }>;
}

export function createXlsxCharBudget(options?: XlsxParseLimitOptions): XlsxCharBudget {
  return {
    usedChars: 0,
    maxChars: options?.maxTotalCellChars ?? XLSX_MAX_TOTAL_CELL_CHARS,
    uniqueSharedStringChars: 0,
    maxSharedStringChars: options?.maxSharedStringsChars ?? XLSX_MAX_SHARED_STRINGS_CHARS,
    formattedSharedCache: new Map(),
  };
}

/**
 * Accounts for materialized cell characters and throws a `VellumError`
 * rather than silently dropping content when the document-wide budget is exceeded (#1281).
 */
export function consumeXlsxCellChars(
  budget: XlsxCharBudget,
  charCount: number,
  sheetName: string,
): void {
  if (charCount <= 0) return;
  const next = budget.usedChars + charCount;
  if (next > budget.maxChars) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX total cell character count exceeds limit (${budget.maxChars}) while reading sheet "${sheetName}".`,
      { details: { totalChars: next, limit: budget.maxChars } },
    );
  }
  budget.usedChars = next;
}

/** Accounts for all materialized cells produced by the WASM fast-path (#1281). */
export function accountSheetCellChars(sheet: XlsxSheet, budget: XlsxCharBudget): void {
  let chars = 0;
  for (const cell of sheet.cells.values()) chars += cell.value.length;
  if (sheet.hiddenCells) {
    for (const cell of sheet.hiddenCells.values()) chars += cell.value.length;
  }
  consumeXlsxCellChars(budget, chars, sheet.name);
}

/**
 * Deduplicates identical shared-string entries to a single JS string instance
 * and enforces the document-wide unique shared-string character cap (#1281).
 */
export function internSharedStrings(
  rawStrings: readonly string[],
  maxSharedChars = XLSX_MAX_SHARED_STRINGS_CHARS,
): { sharedStrings: string[]; uniqueChars: number } {
  const internPool = new Map<string, string>();
  const sharedStrings = new Array<string>(rawStrings.length);
  let uniqueChars = 0;
  for (let i = 0; i < rawStrings.length; i++) {
    const raw = rawStrings[i] ?? "";
    const existing = internPool.get(raw);
    if (existing !== undefined) {
      sharedStrings[i] = existing;
      continue;
    }
    uniqueChars += raw.length;
    if (uniqueChars > maxSharedChars) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `XLSX shared strings total character count exceeds limit (${maxSharedChars}).`,
        { details: { sharedChars: uniqueChars, limit: maxSharedChars } },
      );
    }
    internPool.set(raw, raw);
    sharedStrings[i] = raw;
  }
  return { sharedStrings, uniqueChars };
}

/** Sorts and merges overlapping or adjacent hidden-column intervals (#1688). */
export function mergeColHiddenRanges(ranges: readonly XlsxColHiddenRange[]): XlsxColHiddenRange[] {
  if (ranges.length === 0) return [];
  const valid: XlsxColHiddenRange[] = [];
  for (const r of ranges) {
    if (r.maxCol >= r.minCol) valid.push({ minCol: r.minCol, maxCol: r.maxCol });
  }
  if (valid.length <= 1) return valid;
  valid.sort((a, b) => a.minCol - b.minCol || a.maxCol - b.maxCol);
  const first = valid[0];
  if (!first) return [];
  const merged: XlsxColHiddenRange[] = [first];
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i];
    const prev = merged[merged.length - 1];
    if (!cur || !prev) continue;
    if (cur.minCol <= prev.maxCol + 1) {
      if (cur.maxCol > prev.maxCol) prev.maxCol = cur.maxCol;
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/** Binary search over sorted, merged hidden-column ranges (#1688). */
export function isColInSortedHiddenRanges(
  mergedRanges: readonly XlsxColHiddenRange[],
  col: number,
): boolean {
  let lo = 0;
  let hi = mergedRanges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = mergedRanges[mid];
    if (!range) return false;
    if (col < range.minCol) hi = mid - 1;
    else if (col > range.maxCol) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Computes deduplicated hidden-column count across discrete set and merged ranges (#1688). */
export function countUniqueHiddenCols(
  hiddenCols: ReadonlySet<number>,
  mergedRanges: readonly XlsxColHiddenRange[],
): number {
  let count = 0;
  for (const r of mergedRanges) count += r.maxCol - r.minCol + 1;
  for (const col of hiddenCols) {
    if (!isColInSortedHiddenRanges(mergedRanges, col)) count += 1;
  }
  return count;
}

export interface XlsxLayoutStats {
  totalPages: number;
  layoutWork: number;
  columnLayoutComputes: number;
  hiddenRangeProbes: number;
}

export interface XlsxLayoutBudget extends XlsxLayoutStats {
  readonly maxTotalPages: number;
  readonly maxTotalLayoutWork: number;
}

export function createXlsxLayoutBudget(options?: XlsxLayoutLimitOptions): XlsxLayoutBudget {
  return {
    totalPages: 0,
    layoutWork: 0,
    columnLayoutComputes: 0,
    hiddenRangeProbes: 0,
    maxTotalPages: options?.maxTotalPages ?? XLSX_MAX_TOTAL_PAGES,
    maxTotalLayoutWork: options?.maxTotalLayoutWork ?? XLSX_MAX_TOTAL_LAYOUT_WORK,
  };
}

export function consumeXlsxPages(
  budget: XlsxLayoutBudget,
  pageCount: number,
  sheetName: string,
): void {
  const next = budget.totalPages + pageCount;
  if (next > budget.maxTotalPages) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX total page count exceeds limit (${budget.maxTotalPages}) while laying out sheet "${sheetName}".`,
      { details: { totalPages: next, limit: budget.maxTotalPages } },
    );
  }
  budget.totalPages = next;
}

export function consumeXlsxLayoutWork(
  budget: XlsxLayoutBudget,
  workUnits: number,
  sheetName: string,
): void {
  if (workUnits <= 0) return;
  const next = budget.layoutWork + workUnits;
  if (next > budget.maxTotalLayoutWork) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX layout work exceeds limit (${budget.maxTotalLayoutWork}) while laying out sheet "${sheetName}".`,
      { details: { layoutWork: next, limit: budget.maxTotalLayoutWork } },
    );
  }
  budget.layoutWork = next;
}

/** Resolves a cell's text using the shared string table when present (#1281). */
export function resolveXlsxCellText(cell: XlsxCell, sharedStrings?: readonly string[]): string {
  if (
    cell.value === "" &&
    cell.sharedStringIndex !== undefined &&
    sharedStrings &&
    sharedStrings[cell.sharedStringIndex] !== undefined
  ) {
    return sharedStrings[cell.sharedStringIndex] ?? "";
  }
  return cell.value;
}

/**
 * Formats a shared-string cell value once per `(sharedStringIndex, numFmtId)` pair
 * so repeated cells share the exact same JS string reference (#1281).
 */
export function lookupOrFormatSharedString(
  numFmtId: number | undefined,
  sharedStringIndex: number | undefined,
  formattedSharedCache: Map<string, { text: string; color?: string }> | undefined,
  format: () => { text: string; color?: string },
): { text: string; color?: string } {
  const cacheKey =
    sharedStringIndex !== undefined && formattedSharedCache
      ? `${sharedStringIndex}:${numFmtId ?? -1}`
      : undefined;
  const cached = cacheKey ? formattedSharedCache?.get(cacheKey) : undefined;
  if (cached) return cached;
  const computed = format();
  if (cacheKey && formattedSharedCache) formattedSharedCache.set(cacheKey, computed);
  return computed;
}

/** Shared-string extraction, interning, and char-budget accounting helper (#1281). */
export function buildInternedSharedStrings(
  sharedXml: string,
  parseRaw: (xml: string) => string[],
  decodeText: (text: string) => string,
  charBudget: XlsxCharBudget,
): string[] {
  if (!sharedXml) return [];
  const raw = parseRaw(sharedXml).map(decodeText);
  const { sharedStrings, uniqueChars } = internSharedStrings(raw, charBudget.maxSharedStringChars);
  charBudget.uniqueSharedStringChars = uniqueChars;
  return sharedStrings;
}

/** Parses and validates sheet row index from `<row r="...">` header. */
export function resolveSheetRowIndex(
  rowHeader: string,
  nextRow: number,
  getAttr: (header: string, name: string) => string | null,
  maxRows: number,
): number {
  const rowIdxAttr = getAttr(rowHeader, "r");
  const parsedRow = rowIdxAttr ? Number.parseInt(rowIdxAttr, 10) : Number.NaN;
  const rowIdx = Number.isFinite(parsedRow) && parsedRow > 0 ? parsedRow - 1 : nextRow;
  if (rowIdx >= maxRows) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX row index (${rowIdx + 1}) exceeds Excel limit (${maxRows}).`,
    );
  }
  return rowIdx;
}

/** Reads `xl/media/*` bytes from archive entries. */
export async function readWorkbookMediaEntries(
  entries: ReadonlyArray<{ name: string; compressedSize: number; uncompressedSize: number }>,
  readBytes: (entry: never) => Promise<Uint8Array>,
): Promise<Map<string, Uint8Array>> {
  const media = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.name.toLowerCase().startsWith("xl/media/")) {
      media.set(entry.name, await readBytes(entry as never));
    }
  }
  return media;
}

/** Computes paginated row ranges for a sheet while failing fast on page-count cap overflow (#1688). */
export function computeSheetPageRanges(
  sheet: XlsxSheet,
  layoutBudget: XlsxLayoutBudget,
  defaultRowsPerPage: number,
): Array<[number, number]> {
  const totalRows = Math.max(1, sheet.rows);
  const areaStartRow = sheet.printArea ? Math.max(0, sheet.printArea.startRow) : 0;
  const areaEndRow = sheet.printArea ? Math.min(totalRows, sheet.printArea.endRow + 1) : totalRows;
  // Split sheets with print settings into readable ~40-row pages while preserving 400-row pagination for plain large sheets (#213, #1711).
  const hasPrintSettings = Boolean(sheet.printArea || sheet.manualRowBreaks?.length);
  if (!hasPrintSettings) return computeFilledPageRanges(sheet, defaultRowsPerPage);
  const rowsPerPage = 40;
  const breakSet = new Set(
    (sheet.manualRowBreaks ?? []).filter((b) => b > areaStartRow && b < areaEndRow),
  );
  const remainingPages = Math.max(0, layoutBudget.maxTotalPages - layoutBudget.totalPages);
  const pageRanges: Array<[number, number]> = [];
  let cursor = areaStartRow;
  while (cursor < areaEndRow) {
    if (pageRanges.length >= remainingPages) {
      consumeXlsxPages(layoutBudget, pageRanges.length + 1, sheet.name);
    }
    const autoEnd = Math.min(areaEndRow, cursor + rowsPerPage);
    let nextBreak = autoEnd;
    for (const brk of breakSet) {
      if (brk > cursor && brk < nextBreak) nextBreak = brk;
    }
    const end = Math.max(cursor + 1, nextBreak);
    pageRanges.push([cursor, end]);
    cursor = end;
  }
  return pageRanges.length > 0 ? pageRanges : [[0, totalRows]];
}
