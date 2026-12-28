import { VellumError } from "../../errors.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import { XLSX_MAX_COLS, XLSX_MAX_ROWS } from "../office-limits.js";
import { isColInSortedHiddenRanges } from "./xlsx-caps.js";
import { MAX_XLSX_CF_FORMULA_CHARS, XLSX_CF_FORMULA_TRUNCATED_WARNING } from "./xlsx-cf-formula.js";
import { stripPhoneticRuns } from "./xlsx-format.js";
import { parseSheetMergesWithCaps } from "./xlsx-merge-caps.js";
import { unescapeOoxmlHex } from "./xlsx-rich-text.js";
import type {
  XlsxBandStyle,
  XlsxCell,
  XlsxCellRawType,
  XlsxColHiddenRange,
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
  return matchTagBlocks(xml, "si").map((si) => extractTagText(si.body, "t"));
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
        underline?: XlsxCell["underline"];
        strike?: boolean;
        wrapText?: boolean;
        fill?: string;
        gradientFill?: XlsxCell["gradientFill"];
        patternFill?: XlsxCell["patternFill"];
        color?: string;
        fontSize?: number;
        align?: "left" | "center" | "right";
        specialAlign?: "fill" | "distributed" | "centerContinuous" | "justify";
        vertAlign?: "top" | "center" | "bottom";
        vertSpread?: "justify" | "distributed";
        readingRtl?: true;
        fontName?: string;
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
    ...(style.underline ? { underline: style.underline } : {}),
    ...(style.strike ? { strike: true } : {}),
    ...(style.wrapText ? { wrapText: true } : {}),
    ...(style.color ? { color: style.color } : {}),
    ...(style.fontSize ? { fontSize: style.fontSize } : {}),
    ...(style.specialAlign ? { specialAlign: style.specialAlign } : {}),
    ...(style.align ? { align: style.align } : {}),
    ...(style.vertAlign ? { vertAlign: style.vertAlign } : {}),
    ...(style.vertSpread ? { vertSpread: style.vertSpread } : {}),
    ...(style.readingRtl ? { readingRtl: true } : {}),
    ...(style.fontName ? { fontName: style.fontName } : {}),
    ...(style.textRotation ? { textRotation: style.textRotation } : {}),
    ...(style.indent ? { indent: style.indent } : {}),
    ...(style.shrinkToFit ? { shrinkToFit: true } : {}),
    ...(style.fontVertAlign ? { fontVertAlign: style.fontVertAlign } : {}),
    ...toBandStyle(style),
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
    } else if (rule.formulas?.some((f) => f.trim().length > MAX_XLSX_CF_FORMULA_CHARS)) {
      pushUnique(XLSX_CF_FORMULA_TRUNCATED_WARNING);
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

export function toBandStyle(xf: XlsxBandStyle | undefined): XlsxBandStyle | undefined {
  if (!xf?.fill && !xf?.gradientFill && !xf?.borders) return undefined;
  return {
    ...(xf.fill ? { fill: xf.fill } : {}),
    ...(xf.gradientFill ? { gradientFill: xf.gradientFill } : {}),
    ...(xf.patternFill ? { patternFill: xf.patternFill } : {}),
    ...(xf.borders ? { borders: xf.borders } : {}),
  };
}

/**
 * The workbook's default cell style (`cellXfs` 0) dresses every cell that neither the file, its
 * row nor its column dresses. It is the last column range, so all of those still win (#3477).
 */
export function addDefaultBandStyle(
  ranges: Array<{ minCol: number; maxCol: number; style: XlsxBandStyle }>,
  xf: XlsxBandStyle | undefined,
): void {
  const style = toBandStyle(xf);
  if (style) ranges.push({ minCol: 0, maxCol: Number.MAX_SAFE_INTEGER, style });
}

/** An empty cell the file does not store, looking the way its row or column makes it look (#2782). */
export function createUnstoredCell(sheet: XlsxSheet, row: number, col: number): XlsxCell {
  const ref = `${colIndexToLetters(col)}${row + 1}`;
  return { row, col, ref, value: "", rawType: "s", ...resolveXlsxBandStyle(sheet, row, col) };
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

export { parseColMeta } from "./xlsx-sheet-meta.js";

export function parseSheetMerges(xml: string, name: string) {
  return parseSheetMergesWithCaps(xml, name, matchTagBlocks, getXmlAttr, parseMergeRange);
}
