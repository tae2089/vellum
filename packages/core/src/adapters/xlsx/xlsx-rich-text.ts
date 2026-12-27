import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import { paintAligned } from "./xlsx-alignment.js";
import { lookupOrFormatSharedString } from "./xlsx-caps.js";
import { resolveColorTag } from "./xlsx-colors.js";
import {
  colIndexToLetters,
  parseCellRef,
  pickCellStyleProps,
  resolveCellValue,
} from "./xlsx-cols.js";
import { formatXlsxNumberWithColor, formatXlsxText, type XlsxParsedStyles } from "./xlsx-format.js";
import { parseIsoDateToSerial } from "./xlsx-numfmt-date.js";
import { resolveContrastingTextColor } from "./xlsx-overlays.js";
import { stripPhoneticRuns } from "./xlsx-phonetic.js";
import { detectXlsxCellHasCachedValue } from "./xlsx-share-summary.js";
import type { XlsxCell, XlsxCellRawType, XlsxTextRun } from "./xlsx-types.js";
import { drawUnderline, parseUnderline } from "./xlsx-underline.js";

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
): Omit<XlsxTextRun, "text"> {
  const szTag = matchTagBlocks(rPrBody, "sz")[0];
  const szVal = szTag ? Number.parseFloat(getXmlAttr(szTag.header, "val") ?? "") : Number.NaN;
  const colorTag = matchTagBlocks(rPrBody, "color")[0];
  const underline = parseUnderline(rPrBody);
  const color = colorTag ? resolveColorTag(colorTag.header, themeSlots, indexedColors) : undefined;
  return {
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

function splitRunsIntoLines(runs: readonly XlsxTextRun[]): XlsxTextRun[][] {
  const lines: XlsxTextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([]);
      const seg = parts[i] ?? "";
      if (seg) lines[lines.length - 1]?.push({ ...run, text: seg });
    }
  }
  return lines;
}

function buildRunFont(
  run: XlsxTextRun,
  cell: XlsxCell,
  baseBold: boolean,
  baseFontSize: number,
  fontStack: string,
): { font: string; size: number } {
  const bold = run.bold ?? baseBold;
  const italic = run.italic ?? Boolean(cell.italic);
  const size = run.fontSize ?? baseFontSize;
  return {
    font: `${italic ? "italic " : ""}${bold ? "700" : "400"} ${size}px ${fontStack}`,
    size,
  };
}

function drawRichRunDecoration(
  ctx: CanvasRenderingContext2D,
  run: XlsxTextRun,
  cell: XlsxCell,
  x: number,
  ly: number,
  w: number,
  size: number,
  color: string,
): void {
  const underline = run.underline ?? cell.underline;
  const strike = run.strike ?? Boolean(cell.strike);
  if (!underline && !strike) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.8, size * 0.08);
  if (underline) {
    drawUnderline(ctx, x, ly + size * 0.45, w, underline);
  }
  if (strike) {
    ctx.beginPath();
    ctx.moveTo(x, ly);
    ctx.lineTo(x + w, ly);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draws rich-text runs with per-segment bold, italic, underline, strike, color, and fontSize (#1594). */
export function drawRichXlsxCellRuns(
  ctx: CanvasRenderingContext2D,
  cell: XlsxCell,
  runs: readonly XlsxTextRun[],
  rect: { x: number; y: number; w: number; h: number },
  clipW: number,
  align: "left" | "center" | "right",
  baseFontSize: number,
  baseColor: string,
  bgColor: string | undefined,
  fontStack: string,
  baseBold: boolean,
): void {
  const lines = splitRunsIntoLines(runs);
  const maxSize = runs.reduce((m, r) => Math.max(m, r.fontSize ?? baseFontSize), baseFontSize);
  const lineH = Math.ceil(maxSize * 1.32);
  const startY = rect.y + Math.max(lineH / 2 + 2, (rect.h - lines.length * lineH) / 2 + lineH / 2);

  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + 1, rect.y + 1, Math.max(1, clipW - 2), Math.max(1, rect.h - 2));
  ctx.clip();
  ctx.textAlign = "left";

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li] ?? [];
    const measured = line.map((run) => {
      const { font, size } = buildRunFont(run, cell, baseBold, baseFontSize, fontStack);
      ctx.font = font;
      const w =
        typeof ctx.measureText === "function"
          ? ctx.measureText(run.text).width
          : run.text.length * size * 0.55;
      return { run, font, size, w };
    });
    const totalW = measured.reduce((s, item) => s + item.w, 0);
    const x =
      align === "center"
        ? rect.x + (rect.w - totalW) / 2
        : align === "right"
          ? rect.x + rect.w - 8 - totalW
          : rect.x + 8;
    const ly = startY + li * lineH;
    paintAligned(
      ctx,
      cell.specialAlign,
      measured.map((m) => ({ text: m.run.text, font: m.font, width: m.w })),
      x,
      rect.w - 16,
      (text, pos, index) => {
        const item = measured[index];
        const color = item.run.color
          ? resolveContrastingTextColor(item.run.color, bgColor)
          : baseColor;
        ctx.font = item.font;
        ctx.fillStyle = color;
        ctx.fillText(text, pos, ly);
        drawRichRunDecoration(
          ctx,
          item.run,
          cell,
          pos,
          ly,
          text === item.run.text ? item.w : ctx.measureText(text).width,
          item.size,
          color,
        );
      },
    );
  }
  ctx.restore();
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
    return { value: res.text, fmtColor: res.color, dateSerial, runs: undefined };
  }
  const isText = rawType === "s" || rawType === "str" || rawType === "inlineStr";
  if (!isText) return { value: rawValue, fmtColor: undefined, dateSerial: null, runs: undefined };
  const fmt =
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
  return { value: fmt.text, fmtColor: fmt.color, dateSerial: null, runs };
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
): XlsxCell {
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
  const sAttr = Number.parseInt(getXmlAttr(header, "s") ?? "-1", 10);
  const style = sAttr >= 0 ? styles.xfs[sAttr] : undefined;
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
