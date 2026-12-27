import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { DEFAULT_THEME_SLOTS, resolveColorTag } from "./xlsx-colors.js";
import { isColHidden, isTruthyXmlAttr } from "./xlsx-cols.js";
import {
  parseXlsxDefinedNames,
  parseXlsxRangeRef,
  resolveXlsxRangeRef,
  type XlsxRangeRef,
} from "./xlsx-range-ref.js";
import type { XlsxCell, XlsxSheet, XlsxSparkline } from "./xlsx-types.js";

const MAX_SPARKLINE_CELLS = 1000;
const MAX_ROW = 1_048_576;
const MAX_COL = 16_384;
const NO_HIDDEN_COLS: ReadonlySet<number> = new Set();

function parseSingleSparklineGroup(
  grp: { header: string; body: string },
  sheet: XlsxSheet,
  themeSlots: string[],
): XlsxSparkline[] {
  const rawType = (getXmlAttr(grp.header, "type") ?? "line").toLowerCase();
  const type: XlsxSparkline["type"] =
    rawType === "column" || rawType === "stacked" ? rawType : "line";
  const colorOf = (tag: string) =>
    resolveColorTag(matchTagBlocks(grp.body, tag)[0]?.header, themeSlots);
  const color = colorOf("colorSeries") ?? "#2563eb";
  const negativeColor = colorOf("colorNegative") ?? "#dc2626";
  const displayHidden = isTruthyXmlAttr(getXmlAttr(grp.header, "displayHidden"));
  const out: XlsxSparkline[] = [];
  for (const sp of matchTagBlocks(grp.body, "sparkline")) {
    const f = decodeXmlEntities(matchTagBlocks(sp.body, "f")[0]?.body ?? "").trim();
    const target = parseXlsxRangeRef(matchTagBlocks(sp.body, "sqref")[0]?.body ?? "");
    if (!f || !target || target.startRow >= MAX_ROW || target.startCol >= MAX_COL) continue;
    out.push({
      row: target.startRow,
      col: target.startCol,
      type,
      values: [],
      source: f,
      displayHidden,
      color,
      negativeColor,
    });
    sheet.rows = Math.max(sheet.rows, target.startRow + 1);
    sheet.cols = Math.max(sheet.cols, target.startCol + 1);
  }
  return out;
}

/**
 * Parses OOXML `<x14:sparklineGroups>` (line, column, stacked win/loss) into `sheet.sparklines`
 * (#1696). Values stay empty until `resolveWorkbookSparklines` runs, because the data may live on
 * a sheet that is parsed later.
 */
export function parseXlsxSparklines(
  sheetXml: string,
  sheet: XlsxSheet,
  themeSlots: readonly string[] = [],
): void {
  if (!sheetXml.includes("sparkline")) return;
  const slots = [...(themeSlots.length > 0 ? themeSlots : DEFAULT_THEME_SLOTS)];
  const groups = matchTagBlocks(sheetXml, "sparklineGroup");
  const out = groups.flatMap((grp) => parseSingleSparklineGroup(grp, sheet, slots));
  if (out.length > 0) sheet.sparklines = out;
}

function numericValue(cell: XlsxCell | undefined): number | null {
  if (cell?.rawNumericValue !== undefined) return cell.rawNumericValue;
  if (!cell?.value.trim()) return null;
  const num = Number(cell.value.replace(/,/g, ""));
  return Number.isFinite(num) ? num : null;
}

/** Reads one slot per cell; `null` marks a cell without a number. Hidden cells take no slot. */
function readRangeSlots(
  range: XlsxRangeRef,
  sheet: XlsxSheet,
  displayHidden: boolean,
): Array<number | null> {
  const hiddenCols = sheet.hiddenCols ?? NO_HIDDEN_COLS;
  const hiddenRanges = sheet.hiddenColRanges ?? [];
  const out: Array<number | null> = [];
  for (let r = range.startRow; r <= range.endRow; r++) {
    if (!displayHidden && sheet.hiddenRows?.has(r)) continue;
    for (let c = range.startCol; c <= range.endCol; c++) {
      if (!displayHidden && isColHidden(hiddenCols, hiddenRanges, c)) continue;
      const key = `${r}:${c}`;
      out.push(numericValue(sheet.cells.get(key) ?? sheet.hiddenCells?.get(key)));
    }
  }
  return out;
}

/** Fills in sparkline values once every sheet is parsed; unreadable ranges add one warning per sheet. */
export function resolveWorkbookSparklines(
  sheets: readonly XlsxSheet[],
  wbXml: string,
  warnings: string[],
): void {
  if (!sheets.some((sheet) => sheet.sparklines)) return;
  const names = parseXlsxDefinedNames(wbXml);
  const byName = new Map(sheets.map((sheet) => [sheet.name.toLowerCase(), sheet]));
  for (const sheet of sheets) {
    const unresolved: string[] = [];
    for (const sp of sheet.sparklines ?? []) {
      const range = resolveXlsxRangeRef(sp.source, sheet.name, names);
      const source = byName.get((range?.sheet ?? sheet.name).toLowerCase());
      const area = range
        ? (range.endRow - range.startRow + 1) * (range.endCol - range.startCol + 1)
        : 0;
      if (range && source && area <= MAX_SPARKLINE_CELLS) {
        sp.values = readRangeSlots(range, source, sp.displayHidden);
      } else {
        unresolved.push(sp.source);
      }
    }
    if (unresolved.length === 0) continue;
    warnings.push(
      `Sheet "${sheet.name}": ${unresolved.length} sparkline(s) not drawn because the data range cannot be read (e.g. "${unresolved[0]?.slice(0, 80)}").`,
    );
  }
}
