import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";

export interface XlsxStyleInfo {
  bold?: boolean;
  fill?: string;
  color?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
  numFmtId?: number;
}

export interface XlsxParsedStyles {
  xfs: XlsxStyleInfo[];
  customFormats: Map<number, string>;
}

const BUILTIN_FORMATS = new Map<number, string>([
  [1, "0"],
  [2, "0.00"],
  [3, "#,##0"],
  [4, "#,##0.00"],
  [9, "0%"],
  [10, "0.00%"],
  [14, "yyyy-mm-dd"],
  [15, "d-mmm-yy"],
  [16, "d-mmm"],
  [17, "mmm-yy"],
  [18, "h:mm AM/PM"],
  [19, "h:mm:ss AM/PM"],
  [20, "h:mm"],
  [21, "h:mm:ss"],
  [22, "yyyy-mm-dd h:mm"],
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
]);

const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

// Excel OOXML theme slot order: lt1, dk1, lt2, dk2, accent1..accent6, hlink, folHlink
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

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function cleanFloatText(n: number): string {
  if (!Number.isFinite(n)) return "";
  return String(Number(n.toPrecision(15)));
}

function stripFormatLiterals(code: string): string {
  return code
    .replace(/\[[^\]]*\]/g, "")
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "");
}

function formatExcelDate(serial: number, code: string): string {
  const adjusted = serial > 59 ? serial - 1 : serial;
  const epochMs = Date.UTC(1900, 0, 1) + Math.round((adjusted - 1) * 86_400_000);
  const dt = new Date(epochMs);
  const yyyy = dt.getUTCFullYear();
  const mm = pad2(dt.getUTCMonth() + 1);
  const dd = pad2(dt.getUTCDate());
  const hh = pad2(dt.getUTCHours());
  const min = pad2(dt.getUTCMinutes());
  const lower = stripFormatLiterals(code).toLowerCase();
  const hasDate = /[yd]/.test(lower);
  const hasTime = /h/.test(lower);
  if (hasDate && hasTime) return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  if (hasTime && !hasDate) return `${hh}:${min}`;
  return `${yyyy}-${mm}-${dd}`;
}

function extractCurrencySymbol(code: string): string {
  const bracket = /\[\$([^\]-]+)(?:-[^\]]+)?\]/.exec(code);
  if (bracket?.[1]) return bracket[1];
  const sym = /([₩$€£¥])/.exec(code);
  return sym?.[1] ?? "";
}

function countFractionDigits(section: string): number {
  const dot = section.indexOf(".");
  if (dot < 0) return 0;
  let count = 0;
  for (const ch of section.slice(dot + 1)) {
    if (ch === "0" || ch === "#") count += 1;
    else break;
  }
  return count;
}

function formatNumericWithCommas(value: number, decimals: number, useCommas: boolean): string {
  const sign = value < 0 ? "-" : "";
  const fixed = Math.abs(value).toFixed(decimals);
  if (!useCommas) return `${sign}${fixed}`;
  const [intPart = "0", fracPart] = fixed.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart !== undefined ? `${sign}${grouped}.${fracPart}` : `${sign}${grouped}`;
}

/** Formats an XLSX numeric cell according to its built-in or custom `numFmt` code. (#485) */
export function formatXlsxNumber(
  rawValue: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
): string {
  if (!rawValue) return "";
  const num = Number(rawValue);
  if (!Number.isFinite(num)) return rawValue;
  if (numFmtId === undefined || numFmtId === 0) return cleanFloatText(num);
  const code = customFormats.get(numFmtId) ?? BUILTIN_FORMATS.get(numFmtId);
  if (!code) return cleanFloatText(num);
  const primary = code.split(";")[0] ?? code;
  const stripped = stripFormatLiterals(primary);
  if (DATE_FMT_IDS.has(numFmtId) || (/[ymdh]/i.test(stripped) && !/[#0%]/.test(stripped))) {
    return formatExcelDate(num, primary);
  }
  if (stripped.includes("%")) {
    return `${(num * 100).toFixed(countFractionDigits(stripped))}%`;
  }
  const currency = extractCurrencySymbol(primary);
  const useCommas = stripped.includes(",");
  const decimals = countFractionDigits(stripped);
  if (currency || useCommas || stripped.includes(".")) {
    const formatted = formatNumericWithCommas(num, decimals, useCommas);
    return num < 0 && currency ? `-${currency}${formatted.slice(1)}` : `${currency}${formatted}`;
  }
  return cleanFloatText(num);
}

/** Strips Japanese phonetic guide `<rPh>...</rPh>` blocks before extracting text. (#485, #580) */
export function stripPhoneticRuns(xml: string): string {
  return xml.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, "");
}

function normalizeArgb(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/^#/, "").trim();
  if (clean.length === 8) {
    if (clean.slice(0, 2).toUpperCase() === "00") return undefined;
    const rgb = clean.slice(2);
    return /^[0-9a-fA-F]{6}$/.test(rgb) ? `#${rgb.toLowerCase()}` : undefined;
  }
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toLowerCase()}` : undefined;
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
  if (!themeXml) return slots;
  const scheme = matchTagBlocks(themeXml, "a:clrScheme")[0];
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
    const idx = Number.parseInt(themeRaw, 10);
    const base = themeSlots[idx];
    if (base) {
      const tintRaw = getXmlAttr(header, "tint");
      return tintRaw ? applyTint(base, Number.parseFloat(tintRaw)) : base;
    }
  }
  const indexedRaw = getXmlAttr(header, "indexed");
  if (indexedRaw !== null) {
    const idx = Number.parseInt(indexedRaw, 10);
    return INDEXED_COLORS[idx];
  }
  return undefined;
}

function parseFontEntry(body: string, themeSlots: string[]) {
  const bold = /<b(?:\s+val=["'](?!0|false)[^"']*["'])?\s*\/?>/.test(body);
  const szTag = matchTagBlocks(body, "sz")[0];
  const szVal = szTag ? Number.parseFloat(getXmlAttr(szTag.header, "val") ?? "") : Number.NaN;
  const colorTag = matchTagBlocks(body, "color")[0];
  return {
    bold,
    ...(Number.isFinite(szVal) && szVal > 0 ? { fontSize: szVal } : {}),
    ...(colorTag ? { color: resolveColorTag(colorTag.header, themeSlots) } : {}),
  };
}

function parseFillEntry(body: string, themeSlots: string[]): string | undefined {
  const pat = matchTagBlocks(body, "patternFill")[0];
  if (!pat) return undefined;
  const patType = (getXmlAttr(pat.header, "patternType") ?? "").toLowerCase();
  if (patType && patType !== "solid") return undefined;
  const fg = matchTagBlocks(pat.body, "fgColor")[0];
  return resolveColorTag(fg?.header, themeSlots);
}

function buildXfStyle(
  xf: { header: string; body: string },
  fonts: Array<{ bold: boolean; fontSize?: number; color?: string }>,
  fills: Array<string | undefined>,
): XlsxStyleInfo {
  const font = fonts[Number.parseInt(getXmlAttr(xf.header, "fontId") ?? "0", 10)];
  const fill = fills[Number.parseInt(getXmlAttr(xf.header, "fillId") ?? "0", 10)];
  const numFmtId = Number.parseInt(getXmlAttr(xf.header, "numFmtId") ?? "0", 10);
  const alignBlock = matchTagBlocks(xf.body, "alignment")[0];
  const h = alignBlock ? getXmlAttr(alignBlock.header, "horizontal") : null;
  const align = h === "center" || h === "right" || h === "left" ? h : undefined;
  return {
    ...(font?.bold ? { bold: true } : {}),
    ...(font?.fontSize ? { fontSize: font.fontSize } : {}),
    ...(font?.color ? { color: font.color } : {}),
    ...(fill ? { fill } : {}),
    ...(align ? { align } : {}),
    ...(Number.isFinite(numFmtId) && numFmtId > 0 ? { numFmtId } : {}),
  };
}

/** Parses XLSX `xl/styles.xml` (with optional `xl/theme/theme1.xml`) retaining solid black, font color/size, and `numFmts`. */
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
  const xfsBlock = matchTagBlocks(xml, "cellXfs")[0];
  if (!xfsBlock) return { xfs: [], customFormats };
  const xfs = matchTagBlocks(xfsBlock.body, "xf").map((xf) => buildXfStyle(xf, fonts, fills));
  return { xfs, customFormats };
}
