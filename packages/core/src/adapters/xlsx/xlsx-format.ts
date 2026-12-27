import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import {
  parseIndexedColors,
  parseXlsxGradientFill,
  parseXlsxThemeSlots,
  resolveColorTag,
  resolvePatternFillColor,
} from "./xlsx-colors.js";
import { differentialFont, differentialFormat } from "./xlsx-dxf.js";
import {
  formatXlsxNumber as formatXlsxNumberImpl,
  formatXlsxNumberWithColor as formatXlsxNumberWithColorImpl,
  formatXlsxText as formatXlsxTextImpl,
} from "./xlsx-numfmt.js";
import { parseValidatedCustomNumFmts } from "./xlsx-numfmt-limits.js";
import type {
  XlsxBorderSide,
  XlsxCellBorders,
  XlsxDxfStyle,
  XlsxGradientFill,
  XlsxUnderline,
} from "./xlsx-types.js";
import { parseUnderline } from "./xlsx-underline.js";

export interface XlsxStyleInfo {
  bold?: boolean;
  italic?: boolean;
  underline?: XlsxUnderline;
  strike?: boolean;
  wrapText?: boolean;
  fill?: string;
  gradientFill?: XlsxGradientFill;
  color?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
  specialAlign?: "fill" | "distributed" | "centerContinuous";
  vertAlign?: "top" | "center" | "bottom";
  textRotation?: number;
  indent?: number;
  shrinkToFit?: boolean;
  fontVertAlign?: "superscript" | "subscript";
  numFmtId?: number;
  borders?: XlsxCellBorders;
}

export interface XlsxParsedStyles {
  xfs: XlsxStyleInfo[];
  customFormats: Map<number, string>;
  dxfs?: XlsxDxfStyle[];
  themeSlots?: string[];
  indexedColors?: string[];
  rejectedNumFmtCount?: number;
  warnings?: string[];
}

const BUILTIN_FORMATS = new Map<number, string>([
  [1, "0"],
  [2, "0.00"],
  [3, "#,##0"],
  [4, "#,##0.00"],
  [5, "$#,##0;($#,##0)"],
  [6, "$#,##0;[Red]($#,##0)"],
  [7, "$#,##0.00;($#,##0.00)"],
  [8, "$#,##0.00;[Red]($#,##0.00)"],
  [9, "0%"],
  [10, "0.00%"],
  [11, "0.00E+00"],
  [12, "# ?/?"],
  [13, "# ??/??"],
  [14, "yyyy-mm-dd"],
  [15, "d-mmm-yy"],
  [16, "d-mmm"],
  [17, "mmm-yy"],
  [18, "h:mm AM/PM"],
  [19, "h:mm:ss AM/PM"],
  [20, "h:mm"],
  [21, "h:mm:ss"],
  [22, "yyyy-mm-dd h:mm"],
  [27, 'yyyy"년" m"월"'],
  [28, 'm"월" d"일"'],
  [29, 'm"월" d"일"'],
  [30, "m-d-yy"],
  [31, 'yyyy"년" m"월" d"일"'],
  [32, 'h"시" mm"분"'],
  [33, 'h"시" mm"분" ss"초"'],
  [34, "yyyy-mm-dd"],
  [35, "yyyy-mm-dd"],
  [36, 'yyyy"년" m"월"'],
  [37, "#,##0;(#,##0)"],
  [38, "#,##0;(#,##0)"],
  [39, "#,##0.00;(#,##0.00)"],
  [40, "#,##0.00;(#,##0.00)"],
  [41, "#,##0"],
  [42, "$#,##0"],
  [43, "#,##0.00"],
  [44, "$#,##0.00"],
  [45, "mm:ss"],
  [46, "[h]:mm:ss"],
  [47, "mm:ss.0"],
  [48, "##0.0E+0"],
  [50, 'yyyy"년" m"월"'],
  [51, 'm"월" d"일"'],
  [52, 'yyyy"년" m"월"'],
  [53, 'm"월" d"일"'],
  [54, 'm"월" d"일"'],
  [55, 'yyyy"년" m"월"'],
  [56, 'm"월" d"일"'],
  [57, 'yyyy"년" m"월"'],
  [58, 'm"월" d"일"'],
]);

/** Formats an XLSX numeric cell according to its built-in or custom `numFmt` code (#485, #648). */
export function formatXlsxNumber(
  rawValue: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  date1904 = false,
): string {
  return formatXlsxNumberImpl(rawValue, numFmtId, customFormats, BUILTIN_FORMATS, date1904);
}

/** Formats an XLSX numeric cell and returns any section color directive (`[Red]`, `[ColorN]`) (#1593). */
export function formatXlsxNumberWithColor(
  rawValue: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  date1904 = false,
  indexedColors?: readonly string[],
): { text: string; color?: string } {
  return formatXlsxNumberWithColorImpl(
    rawValue,
    numFmtId,
    customFormats,
    BUILTIN_FORMATS,
    date1904,
    indexedColors,
  );
}

/** Formats an XLSX text cell using its 4th format section or single `@` format (#1459, #1593). */
export function formatXlsxText(
  rawText: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  indexedColors?: readonly string[],
): { text: string; color?: string } {
  return formatXlsxTextImpl(rawText, numFmtId, customFormats, BUILTIN_FORMATS, indexedColors);
}

export { stripPhoneticRuns } from "./xlsx-phonetic.js";

function hasEnabledFlag(body: string, tag: string): boolean {
  const block = matchTagBlocks(body, tag)[0];
  if (!block) return false;
  const val = getXmlAttr(block.header, "val")?.toLowerCase();
  return val !== "0" && val !== "false" && val !== "none";
}

function parseFontEntry(body: string, themeSlots: string[], indexedColors: readonly string[]) {
  const szTag = matchTagBlocks(body, "sz")[0];
  const szVal = szTag ? Number.parseFloat(getXmlAttr(szTag.header, "val") ?? "") : Number.NaN;
  const colorTag = matchTagBlocks(body, "color")[0];
  const vaTag = matchTagBlocks(body, "vertAlign")[0];
  const vaRaw = vaTag ? getXmlAttr(vaTag.header, "val")?.toLowerCase() : null;
  const fontVertAlign: "superscript" | "subscript" | undefined =
    vaRaw === "superscript" || vaRaw === "subscript" ? vaRaw : undefined;
  return {
    bold: hasEnabledFlag(body, "b"),
    italic: hasEnabledFlag(body, "i"),
    underline: parseUnderline(body),
    strike: hasEnabledFlag(body, "strike"),
    ...(Number.isFinite(szVal) && szVal > 0 ? { fontSize: szVal } : {}),
    ...(colorTag ? { color: resolveColorTag(colorTag.header, themeSlots, indexedColors) } : {}),
    ...(fontVertAlign ? { fontVertAlign } : {}),
  };
}

interface ParsedFillEntry {
  fill?: string;
  gradientFill?: XlsxGradientFill;
}

function parseFillEntry(
  body: string,
  themeSlots: string[],
  indexedColors: readonly string[],
): ParsedFillEntry {
  const pat = matchTagBlocks(body, "patternFill")[0];
  if (pat) {
    const patType = (getXmlAttr(pat.header, "patternType") ?? "").toLowerCase();
    const fg = resolveColorTag(
      matchTagBlocks(pat.body, "fgColor")[0]?.header,
      themeSlots,
      indexedColors,
    );
    const bg = resolveColorTag(
      matchTagBlocks(pat.body, "bgColor")[0]?.header,
      themeSlots,
      indexedColors,
    );
    const color = resolvePatternFillColor(patType, fg, bg);
    return color ? { fill: color } : {};
  }
  return parseXlsxGradientFill(body, themeSlots, indexedColors) ?? {};
}

function parseBorderSide(
  body: string,
  tag: string,
  themeSlots: string[],
  indexedColors: readonly string[],
): XlsxBorderSide | undefined {
  const block = matchTagBlocks(body, tag)[0];
  if (!block) return undefined;
  const style = (getXmlAttr(block.header, "style") ?? "").toLowerCase();
  if (!style || style === "none") return undefined;
  const colorTag = matchTagBlocks(block.body, "color")[0];
  const color = resolveColorTag(colorTag?.header, themeSlots, indexedColors);
  return { style, ...(color ? { color } : {}) };
}

function parseBorderEntry(
  borderHeader: string,
  body: string,
  themeSlots: string[],
  indexedColors: readonly string[],
): XlsxCellBorders | undefined {
  const top = parseBorderSide(body, "top", themeSlots, indexedColors);
  const right = parseBorderSide(body, "right", themeSlots, indexedColors);
  const bottom = parseBorderSide(body, "bottom", themeSlots, indexedColors);
  const left = parseBorderSide(body, "left", themeSlots, indexedColors);
  const diagonal = parseBorderSide(body, "diagonal", themeSlots, indexedColors);
  const diagUpRaw = getXmlAttr(borderHeader, "diagonalUp")?.toLowerCase();
  const diagDownRaw = getXmlAttr(borderHeader, "diagonalDown")?.toLowerCase();
  const diagonalUp = diagUpRaw === "1" || diagUpRaw === "true";
  const diagonalDown = diagDownRaw === "1" || diagDownRaw === "true";
  if (!top && !right && !bottom && !left && !diagonal) return undefined;
  return {
    ...(top ? { top } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(diagonal ? { diagonal } : {}),
    ...(diagonalUp ? { diagonalUp: true } : {}),
    ...(diagonalDown ? { diagonalDown: true } : {}),
  };
}

function parseDxfs(
  xml: string,
  formats: ReadonlyMap<number, string>,
  themeSlots: string[],
  indexedColors: readonly string[],
): XlsxDxfStyle[] {
  const block = matchTagBlocks(xml, "dxfs")[0];
  if (!block) return [];
  return matchTagBlocks(block.body, "dxf").map((dxf) => {
    const fontBlock = matchTagBlocks(dxf.body, "font")[0];
    const fillBlock = matchTagBlocks(dxf.body, "fill")[0];
    const font = fontBlock ? parseFontEntry(fontBlock.body, themeSlots, indexedColors) : undefined;
    const fill = fillBlock
      ? parseFillEntry(fillBlock.body, themeSlots, indexedColors).fill
      : undefined;
    const pat = fillBlock ? matchTagBlocks(fillBlock.body, "patternFill")[0] : undefined;
    const dxfBg = pat
      ? resolveColorTag(matchTagBlocks(pat.body, "bgColor")[0]?.header, themeSlots, indexedColors)
      : undefined;
    const resolvedFill = fill ?? dxfBg;
    const border = matchTagBlocks(dxf.body, "border")[0];
    const borders = border
      ? parseBorderEntry(border.header, border.body, themeSlots, indexedColors)
      : undefined;
    const fmt = matchTagBlocks(dxf.body, "numFmt")[0];
    const numFmt = differentialFormat(fmt?.header, formats);
    const flags = buildFontFlags(font);
    return {
      ...(resolvedFill ? { fill: resolvedFill } : {}),
      ...differentialFont(flags, fontBlock?.body),
      ...(borders ? { borders } : {}),
      ...(numFmt ? { numFmt } : {}),
    };
  });
}

function buildFontFlags(font: ReturnType<typeof parseFontEntry> | undefined): XlsxStyleInfo {
  if (!font) return {};
  return {
    ...(font.bold ? { bold: true } : {}),
    ...(font.italic ? { italic: true } : {}),
    ...(font.underline ? { underline: font.underline } : {}),
    ...(font.strike ? { strike: true } : {}),
    ...(font.fontSize ? { fontSize: font.fontSize } : {}),
    ...(font.color ? { color: font.color } : {}),
    ...(font.fontVertAlign ? { fontVertAlign: font.fontVertAlign } : {}),
  };
}

function parseXfAlignment(body: string): Partial<XlsxStyleInfo> {
  const alignBlock = matchTagBlocks(body, "alignment")[0];
  if (!alignBlock) return {};
  const hdr = alignBlock.header;
  const h = getXmlAttr(hdr, "horizontal")?.toLowerCase();
  const v = getXmlAttr(hdr, "vertical")?.toLowerCase();
  const rotRaw = Number.parseInt(getXmlAttr(hdr, "textRotation") ?? "", 10);
  const indRaw = Number.parseInt(getXmlAttr(hdr, "indent") ?? "", 10);
  const wrapAttr = getXmlAttr(hdr, "wrapText")?.toLowerCase();
  const shrinkAttr = getXmlAttr(hdr, "shrinkToFit")?.toLowerCase();
  return {
    ...(wrapAttr === "1" || wrapAttr === "true" ? { wrapText: true } : {}),
    ...(shrinkAttr === "1" || shrinkAttr === "true" ? { shrinkToFit: true } : {}),
    ...(h === "centercontinuous" ? { align: "center", specialAlign: "centerContinuous" } : {}),
    ...(h === "distributed" || h === "fill" ? { align: "left", specialAlign: h } : {}),
    ...(h === "center" || h === "right" || h === "left" ? { align: h } : {}),
    ...(v === "top" || v === "center" || v === "bottom" ? { vertAlign: v } : {}),
    ...(Number.isFinite(rotRaw) && rotRaw > 0 ? { textRotation: rotRaw } : {}),
    ...(Number.isFinite(indRaw) && indRaw > 0 ? { indent: indRaw } : {}),
  };
}

function buildXfStyle(
  xf: { header: string; body: string },
  fonts: ReturnType<typeof parseFontEntry>[],
  fills: ParsedFillEntry[],
  borders: Array<XlsxCellBorders | undefined>,
): XlsxStyleInfo {
  const font = fonts[Number.parseInt(getXmlAttr(xf.header, "fontId") ?? "0", 10)];
  const fillEntry = fills[Number.parseInt(getXmlAttr(xf.header, "fillId") ?? "0", 10)];
  const border = borders[Number.parseInt(getXmlAttr(xf.header, "borderId") ?? "0", 10)];
  const numFmtId = Number.parseInt(getXmlAttr(xf.header, "numFmtId") ?? "0", 10);
  return {
    ...buildFontFlags(font),
    ...parseXfAlignment(xf.body),
    ...(fillEntry?.fill ? { fill: fillEntry.fill } : {}),
    ...(fillEntry?.gradientFill ? { gradientFill: fillEntry.gradientFill } : {}),
    ...(Number.isFinite(numFmtId) && numFmtId > 0 ? { numFmtId } : {}),
    ...(border ? { borders: border } : {}),
  };
}

/** Parses XLSX `xl/styles.xml` retaining openpyxl ARGB colors, indexed palette, borders, wrapText, fonts, `numFmts`, and `dxfs`. */
export function parseXlsxStyles(xml: string, themeXml?: string): XlsxParsedStyles {
  const themeSlots = parseXlsxThemeSlots(themeXml);
  const indexedColors = parseIndexedColors(xml);
  const { customFormats, rejectedNumFmtCount, warnings } = parseValidatedCustomNumFmts(
    xml,
    matchTagBlocks,
    getXmlAttr,
    decodeXmlEntities,
  );
  const styleMeta = {
    ...(rejectedNumFmtCount > 0 ? { rejectedNumFmtCount } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  const fontsBlock = matchTagBlocks(xml, "fonts")[0];
  const fonts = fontsBlock
    ? matchTagBlocks(fontsBlock.body, "font").map((f) =>
        parseFontEntry(f.body, themeSlots, indexedColors),
      )
    : [];
  const fillsBlock = matchTagBlocks(xml, "fills")[0];
  const fills = fillsBlock
    ? matchTagBlocks(fillsBlock.body, "fill").map((f) =>
        parseFillEntry(f.body, themeSlots, indexedColors),
      )
    : [];
  const bordersBlock = matchTagBlocks(xml, "borders")[0];
  const borders = bordersBlock
    ? matchTagBlocks(bordersBlock.body, "border").map((b) =>
        parseBorderEntry(b.header, b.body, themeSlots, indexedColors),
      )
    : [];
  const dxfs = parseDxfs(xml, customFormats, themeSlots, indexedColors);
  const xfsBlock = matchTagBlocks(xml, "cellXfs")[0];
  if (!xfsBlock) {
    return {
      xfs: [],
      customFormats,
      themeSlots,
      indexedColors,
      ...styleMeta,
      ...(dxfs.length > 0 ? { dxfs } : {}),
    };
  }
  const xfs = matchTagBlocks(xfsBlock.body, "xf").map((xf) =>
    buildXfStyle(xf, fonts, fills, borders),
  );
  return {
    xfs,
    customFormats,
    themeSlots,
    indexedColors,
    ...styleMeta,
    ...(dxfs.length > 0 ? { dxfs } : {}),
  };
}
