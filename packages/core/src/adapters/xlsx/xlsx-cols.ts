import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { XLSX_MAX_COLS } from "../office-limits.js";
import type { XlsxCell, XlsxColHiddenRange, XlsxColWidthRange, XlsxSheet } from "./xlsx-types.js";

export function bucketXlsxCellsByPage(
  sheet: XlsxSheet,
  rowsPerPage: number,
): Map<number, XlsxCell[]> {
  const safeStep = Math.max(1, Math.floor(rowsPerPage));
  const buckets = new Map<number, XlsxCell[]>();
  for (const cell of sheet.cells.values()) {
    const pageIdx = Math.floor(cell.row / safeStep);
    let list = buckets.get(pageIdx);
    if (!list) {
      list = [];
      buckets.set(pageIdx, list);
    }
    list.push(cell);
  }
  for (const list of buckets.values()) list.sort((a, b) => a.row - b.row || a.col - b.col);
  return buckets;
}

export function colIndexToLetters(col: number): string {
  let num = col + 1;
  let out = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    num = Math.floor((num - 1) / 26);
  }
  return out;
}

export function parseCellRef(ref: string): { row: number; col: number } {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return { row: 0, col: 0 };
  const letters = (match[1] ?? "A").toUpperCase();
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Math.max(0, Number.parseInt(match[2] ?? "1", 10) - 1), col: Math.max(0, col - 1) };
}

/** Resolves column width across both exact entries and wide `<col min max>` ranges. (#566) */
export function resolveXlsxColWidth(sheet: XlsxSheet, col: number, defaultWidth: number): number {
  const exact = sheet.colWidths.get(col);
  if (exact !== undefined) return exact;
  for (const range of sheet.colWidthRanges ?? []) {
    if (col >= range.minCol && col <= range.maxCol) return range.width;
  }
  return defaultWidth;
}

export function isColHidden(
  hiddenCols: ReadonlySet<number>,
  hiddenRanges: readonly XlsxColHiddenRange[],
  col: number,
): boolean {
  if (hiddenCols.has(col)) return true;
  return hiddenRanges.some((r) => col >= r.minCol && col <= r.maxCol);
}

function isTruthyXmlAttr(value: string | null): boolean {
  const lower = value?.trim().toLowerCase();
  return lower === "1" || lower === "true";
}

function recordColWidthRange(
  minCol: number,
  maxCol: number,
  width: number,
  widths: Map<number, number>,
  ranges: XlsxColWidthRange[],
): void {
  const px = Math.max(48, Math.min(320, Math.round(width * 7.5)));
  if (maxCol - minCol <= 64) {
    for (let i = minCol; i <= maxCol; i++) widths.set(i, px);
  } else {
    ranges.push({ minCol, maxCol, width: px });
  }
}

function recordHiddenColRange(
  minCol: number,
  maxCol: number,
  hiddenCols: Set<number>,
  hiddenRanges: XlsxColHiddenRange[],
): number {
  if (maxCol - minCol <= 64) {
    for (let i = minCol; i <= maxCol; i++) hiddenCols.add(i);
  } else {
    hiddenRanges.push({ minCol, maxCol });
  }
  return maxCol - minCol + 1;
}

export function parseColMeta(xml: string): {
  widths: Map<number, number>;
  widthRanges: XlsxColWidthRange[];
  hiddenCols: Set<number>;
  hiddenRanges: XlsxColHiddenRange[];
  hiddenColCount: number;
} {
  const widths = new Map<number, number>();
  const widthRanges: XlsxColWidthRange[] = [];
  const hiddenCols = new Set<number>();
  const hiddenRanges: XlsxColHiddenRange[] = [];
  let hiddenColCount = 0;

  for (const col of matchTagBlocks(xml, "col")) {
    const min = Number.parseInt(getXmlAttr(col.header, "min") ?? "0", 10);
    const max = Math.min(
      XLSX_MAX_COLS,
      Number.parseInt(getXmlAttr(col.header, "max") ?? String(min), 10),
    );
    const w = Number.parseFloat(getXmlAttr(col.header, "width") ?? "0");
    if (min <= 0 || max < min) continue;
    if (isTruthyXmlAttr(getXmlAttr(col.header, "hidden"))) {
      hiddenColCount += recordHiddenColRange(min - 1, max - 1, hiddenCols, hiddenRanges);
    } else if (w > 0) {
      recordColWidthRange(min - 1, max - 1, w, widths, widthRanges);
    }
  }
  return { widths, widthRanges, hiddenCols, hiddenRanges, hiddenColCount };
}
