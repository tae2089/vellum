import { VellumError } from "../../errors.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import { XLSX_MAX_COLS, XLSX_MAX_MERGES_PER_SHEET, XLSX_MAX_ROWS } from "../office-limits.js";
import {
  countUniqueHiddenCols,
  isColInSortedHiddenRanges,
  mergeColHiddenRanges,
} from "./xlsx-caps.js";
import { stripPhoneticRuns } from "./xlsx-format.js";
import { unescapeOoxmlHex } from "./xlsx-rich-text.js";
import type {
  XlsxBandStyle,
  XlsxCell,
  XlsxCellRawType,
  XlsxColHiddenRange,
  XlsxColWidthRange,
  XlsxMergeRange,
  XlsxSheet,
} from "./xlsx-types.js";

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
  if (hiddenRanges.length === 0) return false;
  return isColInSortedHiddenRanges(hiddenRanges, col);
}

export function isTruthyXmlAttr(value: string | null): boolean {
  const lower = value?.trim().toLowerCase();
  return lower === "1" || lower === "true";
}

export function normalizeZipPath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const part of `${base}/${target}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

export function extractTagText(xml: string, tag: string): string {
  return matchTagBlocks(stripPhoneticRuns(xml), tag)
    .map((b) => decodeXmlTextWithCdata(b.body))
    .join("");
}

export function parseSharedStrings(xml: string): string[] {
  return matchTagBlocks(xml, "si").map((si) => extractTagText(stripPhoneticRuns(si.body), "t"));
}

export function parseWorkbookRels(xml: string): Map<string, string> {
  const rels = new Map<string, string>();
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (id && target) rels.set(id, normalizeZipPath("xl", target));
  }
  return rels;
}

export function resolveCellValue(
  rawType: XlsxCellRawType,
  body: string,
  sharedStrings: string[],
): string {
  if (rawType === "inlineStr") return unescapeOoxmlHex(extractTagText(body, "t"));
  const v = extractTagText(body, "v");
  if (rawType === "s") {
    const idx = Number.parseInt(v, 10);
    return Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
  }
  if (rawType === "b") {
    const trimmed = v.trim().toLowerCase();
    if (trimmed === "1" || trimmed === "true") return "TRUE";
    if (trimmed === "0" || trimmed === "false") return "FALSE";
    return "";
  }
  return v;
}

export function parseMergeRange(ref: string): XlsxMergeRange | null {
  const [a, b] = ref.split(":");
  if (!a || !b) return null;
  const s = parseCellRef(a);
  const e = parseCellRef(b);
  const startRow = Math.min(s.row, e.row);
  const startCol = Math.min(s.col, e.col);
  const endRow = Math.max(s.row, e.row);
  const endCol = Math.max(s.col, e.col);
  if (endRow >= XLSX_MAX_ROWS || endCol >= XLSX_MAX_COLS) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX merge range "${ref}" exceeds Excel row/column limits.`,
    );
  }
  return { startRow, startCol, endRow, endCol };
}

export function pickCellStyleProps(
  style:
    | {
        bold?: boolean;
        italic?: boolean;
        underline?: boolean;
        strike?: boolean;
        wrapText?: boolean;
        fill?: string;
        gradientFill?: XlsxCell["gradientFill"];
        color?: string;
        fontSize?: number;
        align?: "left" | "center" | "right";
        vertAlign?: "top" | "center" | "bottom";
        textRotation?: number;
        indent?: number;
        shrinkToFit?: boolean;
        fontVertAlign?: "superscript" | "subscript";
        borders?: XlsxCell["borders"];
      }
    | undefined,
): Partial<XlsxCell> {
  if (!style) return {};
  return {
    ...(style.bold ? { bold: true } : {}),
    ...(style.italic ? { italic: true } : {}),
    ...(style.underline ? { underline: true } : {}),
    ...(style.strike ? { strike: true } : {}),
    ...(style.wrapText ? { wrapText: true } : {}),
    ...(style.fill ? { fill: style.fill } : {}),
    ...(style.gradientFill ? { gradientFill: style.gradientFill } : {}),
    ...(style.color ? { color: style.color } : {}),
    ...(style.fontSize ? { fontSize: style.fontSize } : {}),
    ...(style.align ? { align: style.align } : {}),
    ...(style.vertAlign ? { vertAlign: style.vertAlign } : {}),
    ...(style.textRotation ? { textRotation: style.textRotation } : {}),
    ...(style.indent ? { indent: style.indent } : {}),
    ...(style.shrinkToFit ? { shrinkToFit: true } : {}),
    ...(style.fontVertAlign ? { fontVertAlign: style.fontVertAlign } : {}),
    ...(style.borders ? { borders: style.borders } : {}),
  };
}

const SUPPORTED_CELL_IS_OPS = new Set([
  "greaterThan",
  "greaterThanOrEqual",
  "lessThan",
  "lessThanOrEqual",
  "equal",
  "notEqual",
  "between",
  "notBetween",
]);

const SIMPLE_CF_EXPR_RE =
  /^\s*=?\s*(\$?[A-Z]+\$?\d+)\s*(>=|<=|<>|>|<|=)\s*(-?\d+(?:\.\d+)?|"[^"]*")\s*$/i;

export function collectCfWarnings(
  name: string,
  rules: ReadonlyArray<{ type: string; rawType?: string; operator?: string; formulas?: string[] }>,
): string[] {
  const warnings: string[] = [];
  const pushUnique = (msg: string) => {
    if (!warnings.includes(msg)) warnings.push(msg);
  };
  for (const rule of rules) {
    if (rule.type === "unsupported") {
      pushUnique(
        `Sheet "${name}": unsupported conditional formatting rule "${rule.rawType ?? "unknown"}".`,
      );
    } else if (
      rule.type === "cellIs" &&
      rule.operator &&
      !SUPPORTED_CELL_IS_OPS.has(rule.operator)
    ) {
      pushUnique(
        `Sheet "${name}": unsupported conditional formatting operator "${rule.operator}".`,
      );
    } else if (rule.type === "expression" && !SIMPLE_CF_EXPR_RE.test(rule.formulas?.[0] ?? "")) {
      pushUnique(
        `Sheet "${name}": unsupported conditional formatting expression "${rule.formulas?.[0] ?? ""}".`,
      );
    }
  }
  return warnings;
}

export function expandSheetBoundsForAnchors(
  sheet: XlsxSheet,
  items: ReadonlyArray<{ toRow: number; toCol: number }>,
): void {
  for (const item of items) {
    sheet.rows = Math.max(sheet.rows, item.toRow + 1);
    sheet.cols = Math.max(sheet.cols, item.toCol + 1);
  }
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

export function toBandStyle(
  xf:
    | { fill?: string; gradientFill?: XlsxCell["gradientFill"]; borders?: XlsxCell["borders"] }
    | undefined,
): XlsxBandStyle | undefined {
  if (!xf?.fill && !xf?.gradientFill && !xf?.borders) return undefined;
  return {
    ...(xf.fill ? { fill: xf.fill } : {}),
    ...(xf.gradientFill ? { gradientFill: xf.gradientFill } : {}),
    ...(xf.borders ? { borders: xf.borders } : {}),
  };
}

/** Resolves row-over-column band style (fill/borders) for missing cells (#1730). */
export function resolveXlsxBandStyle(
  sheet: XlsxSheet,
  row: number,
  col: number,
): XlsxBandStyle | undefined {
  const rowStyle = sheet.rowStyles?.get(row);
  if (rowStyle) return rowStyle;
  const colStyle = sheet.colStyles?.get(col);
  if (colStyle) return colStyle;
  for (const r of sheet.colStyleRanges ?? []) {
    if (col >= r.minCol && col <= r.maxCol) return r.style;
  }
  return undefined;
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
    const w = Number.parseFloat(getXmlAttr(col.header, "width") ?? "0");
    if (min <= 0 || max < min) continue;
    if (isTruthyXmlAttr(getXmlAttr(col.header, "hidden"))) {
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

export function parseSheetMerges(
  xml: string,
  name: string,
): { merges: XlsxMergeRange[]; maxRow: number; maxCol: number } {
  const mergeBlocks = matchTagBlocks(xml, "mergeCell");
  if (mergeBlocks.length > XLSX_MAX_MERGES_PER_SHEET) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `XLSX sheet "${name}" merge count exceeds limit (${XLSX_MAX_MERGES_PER_SHEET}).`,
    );
  }
  const merges: XlsxMergeRange[] = [];
  let maxRow = 0;
  let maxCol = 0;
  for (const mc of mergeBlocks) {
    const ref = getXmlAttr(mc.header, "ref");
    const parsed = ref ? parseMergeRange(ref) : null;
    if (!parsed) continue;
    merges.push(parsed);
    maxRow = Math.max(maxRow, parsed.endRow);
    maxCol = Math.max(maxCol, parsed.endCol);
  }
  return { merges, maxRow, maxCol };
}
