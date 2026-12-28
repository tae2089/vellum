import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { XLSX_MAX_COLS } from "../office-limits.js";
import { countUniqueHiddenCols, mergeColHiddenRanges } from "./xlsx-caps.js";
import { isTruthyXmlAttr, toBandStyle } from "./xlsx-cols.js";
import type {
  XlsxBandStyle,
  XlsxCell,
  XlsxColHiddenRange,
  XlsxColWidthRange,
  XlsxSheet,
} from "./xlsx-types.js";

/** Excel's widest column, in characters; also keeps one column well inside the canvas limit. */
const MAX_COL_CHARS = 255;
const PX_PER_CHAR = 7.5;

/** Narrow columns get slightly more room per character, up to 48px, so short values stay legible. */
function columnWidthPx(chars: number): number {
  const narrow = Math.min(48, Math.round(chars * 8));
  return Math.max(1, narrow, Math.round(Math.min(MAX_COL_CHARS, chars) * PX_PER_CHAR));
}

/** `baseColWidth` counts characters only: a 7px-digit column adds 5px of padding (ECMA-376 18.3.1.81). */
function resolveDefaultColWidth(fmtPr: string): number | undefined {
  const explicit = Number.parseFloat(getXmlAttr(fmtPr, "defaultColWidth") ?? "");
  if (explicit > 0) return columnWidthPx(explicit);
  const base = Number.parseInt(getXmlAttr(fmtPr, "baseColWidth") ?? "", 10);
  return base > 0 ? columnWidthPx(base + 5 / 7) : undefined;
}

function recordColWidthRange(
  minCol: number,
  maxCol: number,
  width: number,
  widths: Map<number, number>,
  ranges: XlsxColWidthRange[],
): void {
  const px = columnWidthPx(width);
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

function recordColBandStyle(
  min: number,
  max: number,
  styleAttr: string | null,
  xfs: ReadonlyArray<{ fill?: string; borders?: XlsxCell["borders"] }>,
  colStyles: Map<number, XlsxBandStyle>,
  colStyleRanges: Array<{ minCol: number; maxCol: number; style: XlsxBandStyle }>,
): void {
  const sIdx = Number.parseInt(styleAttr ?? "-1", 10);
  const band = sIdx >= 0 ? toBandStyle(xfs[sIdx]) : undefined;
  if (!band) return;
  if (max - min <= 64) {
    for (let i = min - 1; i <= max - 1; i++) colStyles.set(i, band);
  } else {
    colStyleRanges.push({ minCol: min - 1, maxCol: max - 1, style: band });
  }
}

export function parseColMeta(
  xml: string,
  xfs: ReadonlyArray<{ fill?: string; borders?: XlsxCell["borders"] }> = [],
): {
  widths: Map<number, number>;
  widthRanges: XlsxColWidthRange[];
  hiddenCols: Set<number>;
  hiddenRanges: XlsxColHiddenRange[];
  hiddenColCount: number;
  colStyles: Map<number, XlsxBandStyle>;
  colStyleRanges: Array<{ minCol: number; maxCol: number; style: XlsxBandStyle }>;
} {
  const widths = new Map<number, number>();
  const widthRanges: XlsxColWidthRange[] = [];
  const hiddenCols = new Set<number>();
  const hiddenRanges: XlsxColHiddenRange[] = [];
  const colStyles = new Map<number, XlsxBandStyle>();
  const colStyleRanges: Array<{ minCol: number; maxCol: number; style: XlsxBandStyle }> = [];
  let hiddenColCount = 0;

  for (const col of matchTagBlocks(xml, "col")) {
    const min = Number.parseInt(getXmlAttr(col.header, "min") ?? "0", 10);
    const max = Math.min(
      XLSX_MAX_COLS,
      Number.parseInt(getXmlAttr(col.header, "max") ?? String(min), 10),
    );
    const w = Number.parseFloat(getXmlAttr(col.header, "width") ?? "");
    if (min <= 0 || max < min) continue;
    if (w === 0 || isTruthyXmlAttr(getXmlAttr(col.header, "hidden"))) {
      recordHiddenColRange(min - 1, max - 1, hiddenCols, hiddenRanges);
    } else if (w > 0) {
      recordColWidthRange(min - 1, max - 1, w, widths, widthRanges);
    }
    recordColBandStyle(min, max, getXmlAttr(col.header, "style"), xfs, colStyles, colStyleRanges);
  }
  const mergedHiddenRanges = mergeColHiddenRanges(hiddenRanges);
  hiddenColCount = countUniqueHiddenCols(hiddenCols, mergedHiddenRanges);
  return {
    widths,
    widthRanges,
    hiddenCols,
    hiddenRanges: mergedHiddenRanges,
    hiddenColCount,
    colStyles,
    colStyleRanges,
  };
}

export function readXlsxFrozenPane(xml: string): { rows: number; columns: number } | undefined {
  if (!xml.includes("pane")) return undefined;
  const view = matchTagBlocks(xml, "sheetView")[0];
  const pane = view && matchTagBlocks(view.body, "pane")[0];
  if (!pane) return undefined;
  const state = getXmlAttr(pane.header, "state");
  if (state !== "frozen" && state !== "frozenSplit") return undefined;
  const read = (axis: string) => {
    const value = Number(getXmlAttr(pane.header, axis));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  };
  const rows = read("ySplit");
  const columns = read("xSplit");
  return rows || columns ? { rows, columns } : undefined;
}

export function parseSheetViewFlags(
  xml: string,
  indexedColors: readonly string[] = [],
): {
  gridColor?: string;
  showZeros?: boolean;
  showFormulas?: boolean;
  showGridLines?: boolean;
  showRowColHeaders?: boolean;
  rightToLeft?: boolean;
  defaultColWidth?: number;
  defaultRowHeight?: number;
} {
  const view = matchTagBlocks(xml, "sheetView")[0];
  const flag = (key: string) => getXmlAttr(view?.header ?? "", key)?.toLowerCase();
  const enabled = (key: string) => ["1", "true"].includes(flag(key) ?? "");
  const disabled = (key: string) => ["0", "false"].includes(flag(key) ?? "");
  // Ids from 64 up name system colours, which is what the default grid already uses.
  const gridColorId = disabled("defaultGridColor")
    ? Number.parseInt(flag("colorId") ?? "", 10)
    : Number.NaN;
  const gridColor = gridColorId < 64 ? indexedColors[gridColorId] : undefined;
  const fmtPr = matchTagBlocks(xml, "sheetFormatPr")[0];
  const defaultColWidth = fmtPr ? resolveDefaultColWidth(fmtPr.header) : undefined;
  const drh = fmtPr
    ? Number.parseFloat(getXmlAttr(fmtPr.header, "defaultRowHeight") ?? "")
    : Number.NaN;
  return {
    ...(disabled("showZeros") ? { showZeros: false } : {}),
    ...(enabled("showFormulas") ? { showFormulas: true } : {}),
    ...(gridColor ? { gridColor } : {}),
    ...(disabled("showGridLines") ? { showGridLines: false } : {}),
    ...(disabled("showRowColHeaders") ? { showRowColHeaders: false } : {}),
    ...(enabled("rightToLeft") ? { rightToLeft: true } : {}),
    ...(defaultColWidth ? { defaultColWidth } : {}),
    ...(Number.isFinite(drh) && drh > 0
      ? { defaultRowHeight: Math.max(16, Math.round(drh * 1.333)) }
      : {}),
  };
}

export function attachXlsxBandAndViewFlags(
  sheet: XlsxSheet,
  viewFlags: ReturnType<typeof parseSheetViewFlags>,
  colMeta: {
    colStyles: Map<number, XlsxBandStyle>;
    colStyleRanges: Array<{ minCol: number; maxCol: number; style: XlsxBandStyle }>;
  },
): void {
  Object.assign(sheet, viewFlags);
  if (colMeta.colStyles.size > 0) sheet.colStyles = colMeta.colStyles;
  if (colMeta.colStyleRanges.length > 0) sheet.colStyleRanges = colMeta.colStyleRanges;
}
