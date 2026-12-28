import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import { lookupOrFormatSharedString } from "./xlsx-caps.js";
import type { XlsxNamedRun } from "./xlsx-cell/font-stack.js";
import type { XlsxDisplayCell } from "./xlsx-cell/general-fit.js";
import type { XlsxScriptRun } from "./xlsx-cell/script-run.js";
import { resolveColorTag } from "./xlsx-colors.js";
import {
  colIndexToLetters,
  parseCellRef,
  pickCellStyleProps,
  resolveCellValue,
} from "./xlsx-cols.js";
import { formatXlsxNumberWithColor, formatXlsxText, type XlsxParsedStyles } from "./xlsx-format.js";
import type { XlsxFormatted } from "./xlsx-numfmt.js";
import { parseIsoDateToSerial } from "./xlsx-numfmt-date.js";
import { stripPhoneticRuns } from "./xlsx-phonetic.js";
import { detectXlsxCellHasCachedValue } from "./xlsx-share-summary.js";
import type { XlsxCell, XlsxCellRawType, XlsxTextRun } from "./xlsx-types.js";
import { parseUnderline } from "./xlsx-underline.js";

/** Decodes OOXML `_xHHHH_` escape sequences and normalizes CRLF/CR to LF (#1459). */
export function unescapeOoxmlHex(text: string): string {
  if (!text.includes("_x") && !text.includes("\r")) return text;
  const decoded = text.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return decoded.replace(/\r\n?/g, "\n");
}

function hasEnabledRunFlag(body: string, tag: string): boolean {
  const block = matchTagBlocks(body, tag)[0];
  if (!block) return false;
  const val = getXmlAttr(block.header, "val")?.toLowerCase();
  return val !== "0" && val !== "false" && val !== "none";
}

function parseRunProps(
  rPrBody: string,
  themeSlots: string[],
  indexedColors?: readonly string[],
): Omit<XlsxScriptRun & XlsxNamedRun, "text"> {
  const szTag = matchTagBlocks(rPrBody, "sz")[0];
  const szVal = szTag ? Number.parseFloat(getXmlAttr(szTag.header, "val") ?? "") : Number.NaN;
  const colorTag = matchTagBlocks(rPrBody, "color")[0];
  const underline = parseUnderline(rPrBody);
  const color = colorTag ? resolveColorTag(colorTag.header, themeSlots, indexedColors) : undefined;
  const faceTag = matchTagBlocks(rPrBody, "rFont")[0];
  const face = faceTag ? getXmlAttr(faceTag.header, "val") : null;
  const vertTag = matchTagBlocks(rPrBody, "vertAlign")[0];
  const vert = vertTag ? getXmlAttr(vertTag.header, "val") : null;
  return {
    ...(face ? { fontName: decodeXmlEntities(face) } : {}),
    ...(vert === "superscript" || vert === "subscript" ? { vertAlign: vert } : {}),
    ...(hasEnabledRunFlag(rPrBody, "b") ? { bold: true } : {}),
    ...(hasEnabledRunFlag(rPrBody, "i") ? { italic: true } : {}),
    ...(underline !== undefined ? { underline } : {}),
    ...(hasEnabledRunFlag(rPrBody, "strike") ? { strike: true } : {}),
    ...(Number.isFinite(szVal) && szVal > 0 ? { fontSize: szVal } : {}),
    ...(color ? { color } : {}),
  };
}

/** Parses OOXML `<r><rPr>...</rPr><t>...</t></r>` rich-text runs inside `<si>` or `<is>` (#1594). */
export function parseXlsxRichRuns(
  xml: string,
  themeSlots: string[] = [],
  indexedColors?: readonly string[],
): XlsxTextRun[] | undefined {
  const clean = stripPhoneticRuns(xml);
  const rBlocks = matchTagBlocks(clean, "r");
  if (rBlocks.length === 0) return undefined;
  let hasStyledRun = false;
  const runs: XlsxTextRun[] = [];
  for (const r of rBlocks) {
    const tText = matchTagBlocks(r.body, "t")
      .map((t) => unescapeOoxmlHex(decodeXmlTextWithCdata(t.body)))
      .join("");
    if (!tText) continue;
    const rPr = matchTagBlocks(r.body, "rPr")[0];
    const props = rPr ? parseRunProps(rPr.body, themeSlots, indexedColors) : {};
    if (
      props.bold ||
      props.italic ||
      props.underline !== undefined ||
      props.strike ||
      props.vertAlign ||
      props.fontName ||
      props.color ||
      props.fontSize
    ) {
      hasStyledRun = true;
    }
    runs.push({ text: tText, ...props });
  }
  return hasStyledRun && runs.length > 0 ? runs : undefined;
}

/** Builds a sparse map of shared-string index -> rich text runs (#1594). */
export function parseSharedStringRuns(
  xml: string,
  themeSlots: string[] = [],
  indexedColors?: readonly string[],
): Map<number, XlsxTextRun[]> {
  const map = new Map<number, XlsxTextRun[]>();
  if (!xml.includes("<rPr")) return map;
  const sis = matchTagBlocks(xml, "si");
  sis.forEach((si, idx) => {
    const runs = parseXlsxRichRuns(si.body, themeSlots, indexedColors);
    if (runs) map.set(idx, runs);
  });
  return map;
}

function resolveCellDisplay(
  rawType: XlsxCellRawType,
  rawValue: string,
  body: string,
  styles: XlsxParsedStyles,
  numFmtId: number | undefined,
  date1904: boolean,
  sharedStringRuns: ReadonlyMap<number, XlsxTextRun[]>,
  sharedStringIndex?: number,
  formattedSharedCache?: Map<string, { text: string; color?: string }>,
) {
  const dateSerial = rawType === "d" ? parseIsoDateToSerial(rawValue, date1904) : null;
  if (rawType === "n" || dateSerial !== null) {
    const numStr = dateSerial !== null ? String(dateSerial) : rawValue;
    const fmtId = dateSerial !== null ? (numFmtId ?? 14) : numFmtId;
    const res = formatXlsxNumberWithColor(
      numStr,
      fmtId,
      styles.customFormats,
      date1904,
      styles.indexedColors,
    );
    return { value: res.text, fmtColor: res.color, dateSerial, runs: undefined, fill: res.fill };
  }
  const isText = rawType === "s" || rawType === "str" || rawType === "inlineStr";
  if (!isText) return { value: rawValue, dateSerial: null };
  const fmt: XlsxFormatted =
    rawType === "s"
      ? lookupOrFormatSharedString(numFmtId, sharedStringIndex, formattedSharedCache, () =>
          formatXlsxText(rawValue, numFmtId, styles.customFormats, styles.indexedColors),
        )
      : formatXlsxText(rawValue, numFmtId, styles.customFormats, styles.indexedColors);
  const unchanged = fmt.text === rawValue;
  const runs = !unchanged
    ? undefined
    : rawType === "s" && sharedStringIndex !== undefined
      ? sharedStringRuns.get(sharedStringIndex)
      : rawType === "inlineStr"
        ? parseXlsxRichRuns(body, styles.themeSlots, styles.indexedColors)
        : undefined;
  return { value: fmt.text, fmtColor: fmt.color, dateSerial: null, runs, fill: fmt.fill };
}

function readRawCellValue(
  rawType: XlsxCellRawType,
  body: string,
  sharedStrings: string[],
): { rawValue: string; sharedStringIndex?: number } {
  if (rawType !== "s") return { rawValue: resolveCellValue(rawType, body, sharedStrings) };
  const idx = Number.parseInt(matchTagBlocks(body, "v")[0]?.body ?? "", 10);
  if (!Number.isFinite(idx) || idx < 0) return { rawValue: "" };
  return { rawValue: sharedStrings[idx] ?? "", sharedStringIndex: idx };
}

/** Marks a number that has no format of its own, or one spelled `General` (#2923). */
function generalFormatFlag(
  rawType: XlsxCellRawType,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
): Pick<XlsxDisplayCell, "generalFormat"> {
  if (rawType !== "n") return {};
  const general =
    numFmtId === undefined || customFormats.get(numFmtId)?.toLowerCase() === "general";
  return general ? { generalFormat: true } : {};
}

/** Parses an OOXML `<c>` block applying number/text formats, `[Color]` directives, and rich runs. */
export function parseXlsxCellBlock(
  header: string,
  body: string,
  fallbackRow: number,
  fallbackCol: number,
  sharedStrings: string[],
  styles: XlsxParsedStyles,
  date1904: boolean,
  sharedStringRuns: ReadonlyMap<number, XlsxTextRun[]>,
  formattedSharedCache?: Map<string, { text: string; color?: string }>,
): XlsxDisplayCell {
  const refAttr = getXmlAttr(header, "r") ?? `${colIndexToLetters(fallbackCol)}${fallbackRow + 1}`;
  const { row, col } = parseCellRef(refAttr);
  const tAttr = getXmlAttr(header, "t");
  const rawType: XlsxCellRawType =
    tAttr === "s" ||
    tAttr === "b" ||
    tAttr === "str" ||
    tAttr === "inlineStr" ||
    tAttr === "d" ||
    tAttr === "e"
      ? tAttr
      : "n";
  // `s` defaults to 0, the workbook's Normal format (#2896).
  const style = styles.xfs[Number.parseInt(getXmlAttr(header, "s") ?? "0", 10)];
  const formulaBlock = matchTagBlocks(body, "f")[0];
  const { rawValue, sharedStringIndex } = readRawCellValue(rawType, body, sharedStrings);
  const safeRawValue = rawType === "n" && !rawValue.trim() ? "" : rawValue;
  const hasCachedValue = detectXlsxCellHasCachedValue(rawType, body, rawValue);
  const disp = resolveCellDisplay(
    rawType,
    safeRawValue,
    body,
    styles,
    style?.numFmtId,
    date1904,
    sharedStringRuns,
    sharedStringIndex,
    formattedSharedCache,
  );
  const rawNumeric =
    rawType === "n" && safeRawValue
      ? Number(safeRawValue)
      : disp.dateSerial !== null
        ? disp.dateSerial
        : Number.NaN;
  return {
    ...generalFormatFlag(rawType, style?.numFmtId, styles.customFormats),
    ...(rawType === "b" && style?.checkbox ? { checkbox: true as const } : {}),
    row,
    col,
    ref: refAttr,
    value: disp.value,
    rawType,
    hasCachedValue,
    ...(sharedStringIndex !== undefined ? { sharedStringIndex } : {}),
    ...(Number.isFinite(rawNumeric) ? { rawNumericValue: rawNumeric } : {}),
    ...(formulaBlock ? { formula: decodeXmlEntities(formulaBlock.body.trim()) } : {}),
    ...pickCellStyleProps(style),
    ...(disp.fmtColor ? { color: disp.fmtColor } : {}),
    ...(disp.runs ? { runs: disp.runs } : {}),
    ...(disp.fill ? { fillText: disp.fill } : {}),
  };
}

export function recordXlsxRowMeta(
  header: string,
  rowIdx: number,
  xfs: XlsxParsedStyles["xfs"],
  rowHeights: Map<number, number>,
  rowStyles: Map<number, import("./xlsx-types.js").XlsxBandStyle>,
  toBand: (
    xf: { fill?: string; borders?: XlsxCell["borders"] } | undefined,
  ) => import("./xlsx-types.js").XlsxBandStyle | undefined,
): void {
  const htAttr = Number.parseFloat(getXmlAttr(header, "ht") ?? "");
  if (Number.isFinite(htAttr) && htAttr > 0) {
    rowHeights.set(rowIdx, Math.max(16, Math.round(htAttr * 1.333)));
  }
  const customFmt = getXmlAttr(header, "customFormat")?.toLowerCase();
  if (customFmt === "1" || customFmt === "true") {
    const sIdx = Number.parseInt(getXmlAttr(header, "s") ?? "-1", 10);
    const band = sIdx >= 0 ? toBand(xfs[sIdx]) : undefined;
    if (band) rowStyles.set(rowIdx, band);
  }
}

export { attachXlsxBandAndViewFlags, parseSheetViewFlags } from "./xlsx-layout.js";
