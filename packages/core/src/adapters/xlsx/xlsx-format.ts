import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseIndexedColors, parseXlsxThemeSlots } from "./xlsx-colors.js";
import {
  formatXlsxNumber as formatXlsxNumberImpl,
  formatXlsxNumberWithColor as formatXlsxNumberWithColorImpl,
  formatXlsxText as formatXlsxTextImpl,
  type XlsxFormatted,
} from "./xlsx-numfmt.js";
import { parseValidatedCustomNumFmts } from "./xlsx-numfmt-limits.js";
import {
  buildFontFlags,
  type ParsedFillEntry,
  parseBorderEntry,
  parseDxfs,
  parseFillEntry,
  parseFontEntry,
} from "./xlsx-style-parts.js";
import { parseTableStyleCatalog } from "./xlsx-table-styles.js";
import type {
  XlsxCellBorders,
  XlsxDxfStyle,
  XlsxGradientFill,
  XlsxPatternFill,
  XlsxTableStyleCatalog,
  XlsxUnderline,
} from "./xlsx-types.js";

export interface XlsxStyleInfo {
  bold?: boolean;
  italic?: boolean;
  underline?: XlsxUnderline;
  strike?: boolean;
  wrapText?: boolean;
  fill?: string;
  gradientFill?: XlsxGradientFill;
  patternFill?: XlsxPatternFill;
  color?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
  specialAlign?: "fill" | "distributed" | "centerContinuous" | "justify";
  vertAlign?: "top" | "center" | "bottom";
  vertSpread?: "justify" | "distributed";
  readingRtl?: true;
  textRotation?: number;
  indent?: number;
  shrinkToFit?: boolean;
  fontVertAlign?: "superscript" | "subscript";
  fontName?: string;
  checkbox?: true;
  numFmtId?: number;
  borders?: XlsxCellBorders;
}

export interface XlsxParsedStyles {
  xfs: XlsxStyleInfo[];
  customFormats: Map<number, string>;
  dxfs?: XlsxDxfStyle[];
  tableStyles?: XlsxTableStyleCatalog;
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
): XlsxFormatted {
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
): XlsxFormatted {
  return formatXlsxTextImpl(rawText, numFmtId, customFormats, BUILTIN_FORMATS, indexedColors);
}

export { stripPhoneticRuns } from "./xlsx-phonetic.js";

const HORIZONTAL_ALIGNMENTS = new Map<string, Pick<XlsxStyleInfo, "align" | "specialAlign">>([
  ["left", { align: "left" }],
  ["center", { align: "center" }],
  ["right", { align: "right" }],
  ["fill", { align: "left", specialAlign: "fill" }],
  ["distributed", { align: "left", specialAlign: "distributed" }],
  ["centercontinuous", { align: "center", specialAlign: "centerContinuous" }],
  ["justify", { specialAlign: "justify" }],
]);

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
    ...HORIZONTAL_ALIGNMENTS.get(h ?? ""),
    ...(v === "top" || v === "center" || v === "bottom" ? { vertAlign: v } : {}),
    ...(v === "justify" || v === "distributed" ? { vertSpread: v } : {}),
    ...(getXmlAttr(hdr, "readingOrder") === "2" ? { readingRtl: true } : {}),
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
    ...(font?.fontName ? { fontName: font.fontName } : {}),
    ...parseXfAlignment(xf.body),
    ...(fillEntry?.fill ? { fill: fillEntry.fill } : {}),
    ...(fillEntry?.gradientFill ? { gradientFill: fillEntry.gradientFill } : {}),
    ...(fillEntry?.patternFill ? { patternFill: fillEntry.patternFill } : {}),
    ...(Number.isFinite(numFmtId) && numFmtId > 0 ? { numFmtId } : {}),
    ...(border ? { borders: border } : {}),
    // The only control Excel attaches to a cell format so far is the checkbox.
    ...(matchTagBlocks(xf.body, "xfComplement").length > 0 ? { checkbox: true } : {}),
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
    tableStyles: parseTableStyleCatalog(xml, dxfs, xfs[0]?.color),
    ...styleMeta,
    ...(dxfs.length > 0 ? { dxfs } : {}),
  };
}
