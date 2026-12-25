import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";

export interface XlsxStyleInfo {
  bold?: boolean;
  fill?: string;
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
  // Excel 1900 epoch with Lotus 1-2-3 leap-year bug adjustment (serial > 59).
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
  const frac = section.slice(dot + 1);
  let count = 0;
  for (const ch of frac) {
    if (ch === "0" || ch === "#") count += 1;
    else break;
  }
  return count;
}

function formatNumericWithCommas(value: number, decimals: number, useCommas: boolean): string {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const fixed = abs.toFixed(decimals);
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
    const decimals = countFractionDigits(stripped);
    return `${(num * 100).toFixed(decimals)}%`;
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

/** Strips Japanese phonetic guide `<rPh>...</rPh>` blocks before extracting text. (#485) */
export function stripPhoneticRuns(xml: string): string {
  return xml.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, "");
}

function normalizeArgb(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/^#/, "").trim();
  const rgb = clean.length === 8 ? clean.slice(2) : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(rgb) || rgb.toUpperCase() === "000000") return undefined;
  return `#${rgb.toLowerCase()}`;
}

/** Parses XLSX `xl/styles.xml` fonts, fills, alignments, and custom `numFmts`. (#485) */
export function parseXlsxStyles(xml: string): XlsxParsedStyles {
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
  const boldFonts = fontsBlock
    ? matchTagBlocks(fontsBlock.body, "font").map((f) =>
        /<b(?:\s+val="(?!0|false)[^"]*")?\s*\/?>/.test(f.body),
      )
    : [];
  const fillsBlock = matchTagBlocks(xml, "fills")[0];
  const fillColors = fillsBlock
    ? matchTagBlocks(fillsBlock.body, "fill").map((f) => {
        const fg = matchTagBlocks(f.body, "fgColor")[0];
        return fg ? normalizeArgb(getXmlAttr(fg.header, "rgb")) : undefined;
      })
    : [];
  const xfsBlock = matchTagBlocks(xml, "cellXfs")[0];
  if (!xfsBlock) return { xfs: [], customFormats };
  const xfs = matchTagBlocks(xfsBlock.body, "xf").map((xf) => {
    const fontId = Number.parseInt(getXmlAttr(xf.header, "fontId") ?? "0", 10);
    const fillId = Number.parseInt(getXmlAttr(xf.header, "fillId") ?? "0", 10);
    const numFmtId = Number.parseInt(getXmlAttr(xf.header, "numFmtId") ?? "0", 10);
    const alignBlock = matchTagBlocks(xf.body, "alignment")[0];
    const h = alignBlock ? getXmlAttr(alignBlock.header, "horizontal") : null;
    const align: "left" | "center" | "right" | undefined =
      h === "center" || h === "right" || h === "left" ? h : undefined;
    return {
      bold: boldFonts[fontId] || undefined,
      fill: fillColors[fillId],
      align,
      ...(Number.isFinite(numFmtId) && numFmtId > 0 ? { numFmtId } : {}),
    };
  });
  return { xfs, customFormats };
}
