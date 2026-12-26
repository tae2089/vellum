import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { formatXlsxNumber as formatXlsxNumberImpl } from "./xlsx-numfmt.js";
import type { XlsxBorderSide, XlsxCellBorders, XlsxDxfStyle } from "./xlsx-types.js";

export interface XlsxStyleInfo {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  wrapText?: boolean;
  fill?: string;
  color?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
  numFmtId?: number;
  borders?: XlsxCellBorders;
}

export interface XlsxParsedStyles {
  xfs: XlsxStyleInfo[];
  customFormats: Map<number, string>;
  dxfs?: XlsxDxfStyle[];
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

const DEFAULT_THEME_SLOTS = [
  "#ffffff",
  "#000000",
  "#e7e6e6",
  "#44546a",
  "#4472c4",
  "#ed7d31",
  "#a5a5a5",
  "#ffc000",
  "#5b9bd5",
  "#70ad47",
  "#0563c1",
  "#954f72",
];

const INDEXED_COLORS: Readonly<Record<number, string>> = {
  0: "#000000",
  1: "#ffffff",
  2: "#ff0000",
  3: "#00ff00",
  4: "#0000ff",
  5: "#ffff00",
  6: "#ff00ff",
  7: "#00ffff",
  8: "#000000",
  9: "#ffffff",
  64: "#000000",
};

/** Formats an XLSX numeric cell according to its built-in or custom `numFmt` code (#485, #648). */
export function formatXlsxNumber(
  rawValue: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  date1904 = false,
): string {
  return formatXlsxNumberImpl(rawValue, numFmtId, customFormats, BUILTIN_FORMATS, date1904);
}

/** Strips Japanese phonetic guide `<rPh>...</rPh>` blocks before extracting text. (#485, #580) */
export function stripPhoneticRuns(xml: string): string {
  return xml.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, "");
}

/** Normalizes 6-char RGB or 8-char ARGB hex ignoring leading alpha byte (#671 openpyxl compat). */
function normalizeArgb(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/^#/, "").trim();
  const rgb = clean.length === 8 ? clean.slice(2) : clean;
  return /^[0-9a-fA-F]{6}$/.test(rgb) ? `#${rgb.toLowerCase()}` : undefined;
}

function applyTint(hex: string, tint: number): string {
  if (!Number.isFinite(tint) || tint === 0) return hex;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  const adj = (c: number) =>
    Math.max(0, Math.min(255, Math.round(tint < 0 ? c * (1 + tint) : c + (255 - c) * tint)));
  return `#${adj(r).toString(16).padStart(2, "0")}${adj(g).toString(16).padStart(2, "0")}${adj(b).toString(16).padStart(2, "0")}`;
}

function parseXlsxThemeSlots(themeXml?: string): string[] {
  const slots = [...DEFAULT_THEME_SLOTS];
  const scheme = themeXml ? matchTagBlocks(themeXml, "a:clrScheme")[0] : undefined;
  if (!scheme) return slots;
  const order = [
    "lt1",
    "dk1",
    "lt2",
    "dk2",
    "accent1",
    "accent2",
    "accent3",
    "accent4",
    "accent5",
    "accent6",
    "hlink",
    "folHlink",
  ];
  order.forEach((name, idx) => {
    const tag = matchTagBlocks(scheme.body, `a:${name}`)[0];
    if (!tag) return;
    const srgb = matchTagBlocks(tag.body, "a:srgbClr")[0];
    const sys = matchTagBlocks(tag.body, "a:sysClr")[0];
    const hex =
      normalizeArgb(srgb ? getXmlAttr(srgb.header, "val") : null) ??
      normalizeArgb(sys ? getXmlAttr(sys.header, "lastClr") : null);
    if (hex) slots[idx] = hex;
  });
  return slots;
}

function resolveColorTag(header: string | undefined, themeSlots: string[]): string | undefined {
  if (!header) return undefined;
  const rgb = normalizeArgb(getXmlAttr(header, "rgb"));
  if (rgb) return rgb;
  const themeRaw = getXmlAttr(header, "theme");
  if (themeRaw !== null) {
    const base = themeSlots[Number.parseInt(themeRaw, 10)];
    if (base) {
      const tintRaw = getXmlAttr(header, "tint");
      return tintRaw ? applyTint(base, Number.parseFloat(tintRaw)) : base;
    }
  }
  const indexedRaw = getXmlAttr(header, "indexed");
  return indexedRaw !== null ? INDEXED_COLORS[Number.parseInt(indexedRaw, 10)] : undefined;
}

function hasEnabledFlag(body: string, tag: string): boolean {
  const block = matchTagBlocks(body, tag)[0];
  if (!block) return false;
  const val = getXmlAttr(block.header, "val")?.toLowerCase();
  return val !== "0" && val !== "false" && val !== "none";
}

function parseFontEntry(body: string, themeSlots: string[]) {
  const szTag = matchTagBlocks(body, "sz")[0];
  const szVal = szTag ? Number.parseFloat(getXmlAttr(szTag.header, "val") ?? "") : Number.NaN;
  const colorTag = matchTagBlocks(body, "color")[0];
  return {
    bold: hasEnabledFlag(body, "b"),
    italic: hasEnabledFlag(body, "i"),
    underline: hasEnabledFlag(body, "u"),
    strike: hasEnabledFlag(body, "strike"),
    ...(Number.isFinite(szVal) && szVal > 0 ? { fontSize: szVal } : {}),
    ...(colorTag ? { color: resolveColorTag(colorTag.header, themeSlots) } : {}),
  };
}

function parseFillEntry(body: string, themeSlots: string[]): string | undefined {
  const pat = matchTagBlocks(body, "patternFill")[0];
  if (!pat) return undefined;
  const patType = (getXmlAttr(pat.header, "patternType") ?? "").toLowerCase();
  if (patType === "none" || (patType && patType !== "solid")) return undefined;
  const fg = matchTagBlocks(pat.body, "fgColor")[0];
  const bg = matchTagBlocks(pat.body, "bgColor")[0];
  return (
    resolveColorTag(fg?.header, themeSlots) ??
    (patType === "solid" ? resolveColorTag(bg?.header, themeSlots) : undefined)
  );
}

function parseBorderSide(
  body: string,
  tag: string,
  themeSlots: string[],
): XlsxBorderSide | undefined {
  const block = matchTagBlocks(body, tag)[0];
  if (!block) return undefined;
  const style = (getXmlAttr(block.header, "style") ?? "").toLowerCase();
  if (!style || style === "none") return undefined;
  const colorTag = matchTagBlocks(block.body, "color")[0];
  const color = resolveColorTag(colorTag?.header, themeSlots);
  return { style, ...(color ? { color } : {}) };
}

function parseBorderEntry(body: string, themeSlots: string[]): XlsxCellBorders | undefined {
  const top = parseBorderSide(body, "top", themeSlots);
  const right = parseBorderSide(body, "right", themeSlots);
  const bottom = parseBorderSide(body, "bottom", themeSlots);
  const left = parseBorderSide(body, "left", themeSlots);
  if (!top && !right && !bottom && !left) return undefined;
  return {
    ...(top ? { top } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
  };
}

function parseDxfs(xml: string, themeSlots: string[]): XlsxDxfStyle[] {
  const block = matchTagBlocks(xml, "dxfs")[0];
  if (!block) return [];
  return matchTagBlocks(block.body, "dxf").map((dxf) => {
    const fontBlock = matchTagBlocks(dxf.body, "font")[0];
    const fillBlock = matchTagBlocks(dxf.body, "fill")[0];
    const font = fontBlock ? parseFontEntry(fontBlock.body, themeSlots) : undefined;
    const fill = fillBlock ? parseFillEntry(fillBlock.body, themeSlots) : undefined;
    const pat = fillBlock ? matchTagBlocks(fillBlock.body, "patternFill")[0] : undefined;
    const dxfBg = pat
      ? resolveColorTag(matchTagBlocks(pat.body, "bgColor")[0]?.header, themeSlots)
      : undefined;
    const resolvedFill = fill ?? dxfBg;
    return {
      ...(resolvedFill ? { fill: resolvedFill } : {}),
      ...(font?.color ? { color: font.color } : {}),
      ...(font?.bold ? { bold: true } : {}),
    };
  });
}

function buildFontFlags(font: ReturnType<typeof parseFontEntry> | undefined): XlsxStyleInfo {
  if (!font) return {};
  return {
    ...(font.bold ? { bold: true } : {}),
    ...(font.italic ? { italic: true } : {}),
    ...(font.underline ? { underline: true } : {}),
    ...(font.strike ? { strike: true } : {}),
    ...(font.fontSize ? { fontSize: font.fontSize } : {}),
    ...(font.color ? { color: font.color } : {}),
  };
}

function buildXfStyle(
  xf: { header: string; body: string },
  fonts: ReturnType<typeof parseFontEntry>[],
  fills: Array<string | undefined>,
  borders: Array<XlsxCellBorders | undefined>,
): XlsxStyleInfo {
  const font = fonts[Number.parseInt(getXmlAttr(xf.header, "fontId") ?? "0", 10)];
  const fill = fills[Number.parseInt(getXmlAttr(xf.header, "fillId") ?? "0", 10)];
  const border = borders[Number.parseInt(getXmlAttr(xf.header, "borderId") ?? "0", 10)];
  const numFmtId = Number.parseInt(getXmlAttr(xf.header, "numFmtId") ?? "0", 10);
  const alignBlock = matchTagBlocks(xf.body, "alignment")[0];
  const h = alignBlock ? getXmlAttr(alignBlock.header, "horizontal") : null;
  const wrapAttr = alignBlock ? getXmlAttr(alignBlock.header, "wrapText")?.toLowerCase() : null;
  const align = h === "center" || h === "right" || h === "left" ? h : undefined;
  return {
    ...buildFontFlags(font),
    ...(wrapAttr === "1" || wrapAttr === "true" ? { wrapText: true } : {}),
    ...(fill ? { fill } : {}),
    ...(align ? { align } : {}),
    ...(Number.isFinite(numFmtId) && numFmtId > 0 ? { numFmtId } : {}),
    ...(border ? { borders: border } : {}),
  };
}

/** Parses XLSX `xl/styles.xml` retaining openpyxl ARGB colors, borders, wrapText, fonts, `numFmts`, and `dxfs`. */
export function parseXlsxStyles(xml: string, themeXml?: string): XlsxParsedStyles {
  const themeSlots = parseXlsxThemeSlots(themeXml);
  const customFormats = new Map<number, string>();
  const numFmtsBlock = matchTagBlocks(xml, "numFmts")[0];
  if (numFmtsBlock) {
    for (const nf of matchTagBlocks(numFmtsBlock.body, "numFmt")) {
      const id = Number.parseInt(getXmlAttr(nf.header, "numFmtId") ?? "-1", 10);
      const code = getXmlAttr(nf.header, "formatCode");
      if (id >= 0 && code) customFormats.set(id, decodeXmlEntities(code));
    }
  }
  const fontsBlock = matchTagBlocks(xml, "fonts")[0];
  const fonts = fontsBlock
    ? matchTagBlocks(fontsBlock.body, "font").map((f) => parseFontEntry(f.body, themeSlots))
    : [];
  const fillsBlock = matchTagBlocks(xml, "fills")[0];
  const fills = fillsBlock
    ? matchTagBlocks(fillsBlock.body, "fill").map((f) => parseFillEntry(f.body, themeSlots))
    : [];
  const bordersBlock = matchTagBlocks(xml, "borders")[0];
  const borders = bordersBlock
    ? matchTagBlocks(bordersBlock.body, "border").map((b) => parseBorderEntry(b.body, themeSlots))
    : [];
  const dxfs = parseDxfs(xml, themeSlots);
  const xfsBlock = matchTagBlocks(xml, "cellXfs")[0];
  if (!xfsBlock) return { xfs: [], customFormats, ...(dxfs.length > 0 ? { dxfs } : {}) };
  const xfs = matchTagBlocks(xfsBlock.body, "xf").map((xf) =>
    buildXfStyle(xf, fonts, fills, borders),
  );
  return { xfs, customFormats, ...(dxfs.length > 0 ? { dxfs } : {}) };
}
