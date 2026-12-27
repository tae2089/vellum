import { matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import type { XlsxCell, XlsxCellRawType, XlsxParsedWorkbook, XlsxSheet } from "./xlsx-types.js";

/** Determines whether an OOXML `<c>` cell body carries an explicit stored value/cached result. */
export function detectXlsxCellHasCachedValue(
  rawType: XlsxCellRawType,
  body: string,
  rawValue: string,
): boolean {
  if (rawType === "inlineStr") {
    return matchTagBlocks(body, "is").length > 0 && rawValue.length > 0;
  }
  const vBlock = matchTagBlocks(body, "v")[0];
  if (vBlock === undefined) return false;
  if (rawType === "str") return true;
  return decodeXmlTextWithCdata(vBlock.body).trim().length > 0;
}

export type XlsxShareLocale = "ko" | "en";

export interface XlsxFormulaReviewSummary {
  /** Number of inspected sheets (count only — sheet names are NEVER exposed). */
  sheetCount: number;
  /** Total formula cells across inspected sheets (`cachedFormulaCount + missingCachedFormulaCount`). */
  formulaCellCount: number;
  /** Formula cells carrying a stored cached result (numeric `0` and boolean `FALSE` count as PRESENT). */
  cachedFormulaCount: number;
  /** Formula cells missing a stored cached result (never replaced with fabricated placeholder numbers). */
  missingCachedFormulaCount: number;
  /** Non-formula cells holding a regular value (numeric `0` and boolean `FALSE` count as values). */
  valueCellCount: number;
  /** Non-formula cells with no stored value (e.g. style-only cells). */
  emptyCellCount: number;
  /** True when cached formula results are used; warns that freshness is NOT guaranteed. */
  usesCachedResults: boolean;
  /** True when at least one formula cell lacks a cached result. */
  hasMissingCachedResults: boolean;
  /** Explicit recalculation disclaimer (only guarantees no formula execution or external refresh). */
  staleResultWarning: boolean;
  messages: {
    ko: string;
    en: string;
  };
}

function hasStoredRegularValue(cell: XlsxCell): boolean {
  if (cell.hasCachedValue !== undefined) return cell.hasCachedValue;
  if (cell.rawType === "n" && cell.rawNumericValue !== undefined) {
    return Number.isFinite(cell.rawNumericValue);
  }
  return cell.value.length > 0;
}

function isFormulaCell(cell: XlsxCell): boolean {
  return cell.formula !== undefined;
}

function formatKoMessage(s: Omit<XlsxFormulaReviewSummary, "messages">): string {
  const counts =
    `시트 ${s.sheetCount}개 기준 수식 셀 ${s.formulaCellCount}개` +
    `(저장 결과 있음 ${s.cachedFormulaCount}, 결과 미제공 ${s.missingCachedFormulaCount}), ` +
    `일반 값 셀 ${s.valueCellCount}개.`;
  const cachedNote = s.usesCachedResults
    ? " 파일에 저장된 계산 결과를 표시하며 최신 재계산을 보장하지 않습니다."
    : "";
  const missingNote = s.hasMissingCachedResults
    ? " 저장 결과가 없는 수식 셀은 임의의 숫자로 대체하지 않습니다."
    : "";
  return `XLSX 검토 요약: ${counts}${cachedNote}${missingNote} 수식 원문·셀 값·시트 이름 미포함.`;
}

function formatEnMessage(s: Omit<XlsxFormulaReviewSummary, "messages">): string {
  const counts =
    `Across ${s.sheetCount} sheet(s): ${s.formulaCellCount} formula cell(s)` +
    ` (${s.cachedFormulaCount} with cached result, ${s.missingCachedFormulaCount} missing cached result), ` +
    `${s.valueCellCount} regular value cell(s).`;
  const cachedNote = s.usesCachedResults
    ? " Cached results do not guarantee fresh recalculation."
    : "";
  const missingNote = s.hasMissingCachedResults
    ? " Missing cached results are not replaced with placeholder numbers."
    : "";
  return `XLSX review summary: ${counts}${cachedNote}${missingNote} Raw formulas, cell values, and sheet names omitted.`;
}

function tallySheetCells(
  cells: Iterable<XlsxCell>,
  acc: {
    cachedFormulaCount: number;
    missingCachedFormulaCount: number;
    valueCellCount: number;
    emptyCellCount: number;
  },
): void {
  for (const cell of cells) {
    const hasValue = hasStoredRegularValue(cell);
    if (isFormulaCell(cell)) {
      if (hasValue) acc.cachedFormulaCount += 1;
      else acc.missingCachedFormulaCount += 1;
    } else if (hasValue) {
      acc.valueCellCount += 1;
    } else {
      acc.emptyCellCount += 1;
    }
  }
}

/**
 * Formats the privacy-safe XLSX formula review summary in Korean or English (#1129).
 */
export function formatXlsxFormulaReviewMessage(
  summary: XlsxFormulaReviewSummary,
  locale: XlsxShareLocale,
): string {
  return locale === "ko" ? summary.messages.ko : summary.messages.en;
}

/**
 * Summarizes formula cells (with vs. without stored cached results) and regular value cells
 * across sheets without exposing raw formulas, cell values, or sheet names (#1129).
 * Numeric `0` and boolean `FALSE` are treated as PRESENT cached results/values.
 */
export function summarizeXlsxSheetsFormulaReview(
  sheets: readonly XlsxSheet[],
): XlsxFormulaReviewSummary {
  const acc = {
    cachedFormulaCount: 0,
    missingCachedFormulaCount: 0,
    valueCellCount: 0,
    emptyCellCount: 0,
  };
  for (const sheet of sheets) {
    tallySheetCells(sheet.cells.values(), acc);
    if (sheet.hiddenCells) tallySheetCells(sheet.hiddenCells.values(), acc);
  }
  const formulaCellCount = acc.cachedFormulaCount + acc.missingCachedFormulaCount;
  const usesCachedResults = acc.cachedFormulaCount > 0;
  const hasMissingCachedResults = acc.missingCachedFormulaCount > 0;
  const base: Omit<XlsxFormulaReviewSummary, "messages"> = {
    sheetCount: sheets.length,
    formulaCellCount,
    cachedFormulaCount: acc.cachedFormulaCount,
    missingCachedFormulaCount: acc.missingCachedFormulaCount,
    valueCellCount: acc.valueCellCount,
    emptyCellCount: acc.emptyCellCount,
    usesCachedResults,
    hasMissingCachedResults,
    staleResultWarning: usesCachedResults,
  };
  return {
    ...base,
    messages: {
      ko: formatKoMessage(base),
      en: formatEnMessage(base),
    },
  };
}

/**
 * Convenience wrapper accepting a parsed XLSX workbook (#1129).
 */
export function summarizeXlsxFormulaReview(
  workbook: Pick<XlsxParsedWorkbook, "sheets">,
): XlsxFormulaReviewSummary {
  return summarizeXlsxSheetsFormulaReview(workbook.sheets);
}
