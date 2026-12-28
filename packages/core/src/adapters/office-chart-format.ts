const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const PRESET_COLOR_MAP: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  lime: "#00ff00",
  blue: "#0000ff",
  yellow: "#ffff00",
  orange: "#ffa500",
  purple: "#800080",
  gray: "#808080",
  grey: "#808080",
  cyan: "#00ffff",
  magenta: "#ff00ff",
};

const EXCEL_1900_EPOCH_MS = Date.UTC(1899, 11, 30);
const EXCEL_1900_PRE_MAR_EPOCH_MS = Date.UTC(1899, 11, 31);
const EXCEL_1904_EPOCH_MS = Date.UTC(1904, 0, 1);
const MS_PER_DAY = 86_400_000;

/** Extracts a CSS `#rrggbb` color from an `<a:solidFill>` XML fragment. */
export function extractSolidFillHex(xml: string | undefined): string | undefined {
  if (!xml) return undefined;
  const srgb = /<a:srgbClr\b[^>]*\bval\s*=\s*["']([0-9A-Fa-f]{6,8})["']/i.exec(xml)?.[1];
  if (srgb) return `#${srgb.slice(-6).toLowerCase()}`;
  const prst = /<a:prstClr\b[^>]*\bval\s*=\s*["']([A-Za-z]+)["']/i.exec(xml)?.[1]?.toLowerCase();
  return prst ? PRESET_COLOR_MAP[prst] : undefined;
}

function stripFormatLiterals(formatCode: string): string {
  return formatCode
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/_./g, "")
    .replace(/\[[^\]]*\]/g, "");
}

function primaryFormatSection(formatCode: string, value: number): string {
  const parts = formatCode.split(";");
  if (value < 0 && parts[1] !== undefined) return parts[1];
  if (value === 0 && parts[2] !== undefined) return parts[2];
  return parts[0] ?? formatCode;
}

/** Returns true when an Excel `numFmt` format code represents a date or time value. */
export function isDateFormatCode(formatCode: string | undefined): boolean {
  if (!formatCode || formatCode.toLowerCase() === "general") return false;
  const cleaned = stripFormatLiterals(formatCode.split(";")[0] ?? formatCode);
  return /[ydmhs]/i.test(cleaned);
}

/** Returns true when an Excel `numFmt` format code represents a percentage. */
export function isPercentFormatCode(formatCode: string | undefined): boolean {
  if (!formatCode || formatCode.toLowerCase() === "general") return false;
  const cleaned = stripFormatLiterals(formatCode.split(";")[0] ?? formatCode);
  return cleaned.includes("%");
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateToken(token: string, dt: Date, prevWasHourOrNextSec: boolean): string {
  const lower = token.toLowerCase();
  const year = dt.getUTCFullYear();
  const month = dt.getUTCMonth();
  const day = dt.getUTCDate();
  if (lower === "yyyy") return String(year);
  if (lower === "yy") return pad2(year % 100);
  if (lower === "mmmm") return FULL_MONTHS[month] ?? "";
  if (lower === "mmm") return SHORT_MONTHS[month] ?? "";
  if (lower === "mm") return prevWasHourOrNextSec ? pad2(dt.getUTCMinutes()) : pad2(month + 1);
  if (lower === "m") return prevWasHourOrNextSec ? String(dt.getUTCMinutes()) : String(month + 1);
  if (lower === "dd") return pad2(day);
  if (lower === "d") return String(day);
  if (lower === "hh") return pad2(dt.getUTCHours());
  if (lower === "h") return String(dt.getUTCHours());
  if (lower === "ss") return pad2(dt.getUTCSeconds());
  if (lower === "s") return String(dt.getUTCSeconds());
  return token;
}

/** Formats an Excel date serial number according to an OOXML `numFmt` code. */
export function formatExcelSerialDate(
  serial: number,
  formatCode: string,
  date1904 = false,
): string {
  if (!Number.isFinite(serial)) return "";
  const epoch = date1904
    ? EXCEL_1904_EPOCH_MS
    : serial >= 61
      ? EXCEL_1900_EPOCH_MS
      : EXCEL_1900_PRE_MAR_EPOCH_MS;
  const dt = new Date(epoch + Math.round(serial * MS_PER_DAY));
  const section = (formatCode.split(";")[0] ?? formatCode).replace(/\[[^\]]*\]/g, "");
  const tokenRe = /"([^"]*)"|\\(.)|(yyyy|yy|mmmm|mmm|mm|m|dd|d|hh|h|ss|s)/gi;
  const matches = [...section.matchAll(tokenRe)];
  let out = "";
  let cursor = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (!m || m.index === undefined) continue;
    out += section.slice(cursor, m.index);
    if (m[1] !== undefined) out += m[1];
    else if (m[2] !== undefined) out += m[2];
    else if (m[3] !== undefined) {
      const prev = matches[i - 1]?.[3]?.toLowerCase() ?? "";
      const next = matches[i + 1]?.[3]?.toLowerCase() ?? "";
      const isMinute = prev === "h" || prev === "hh" || next === "s" || next === "ss";
      out += formatDateToken(m[3], dt, isMinute);
    }
    cursor = m.index + m[0].length;
  }
  return out + section.slice(cursor);
}

/** Formats a chart category label, converting Excel date serials when `formatCode` is a date pattern. */
export function formatChartCategory(
  raw: string,
  formatCode: string | undefined,
  date1904 = false,
): string {
  if (!formatCode || !isDateFormatCode(formatCode)) return raw;
  const trimmed = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return raw;
  const serial = Number.parseFloat(trimmed);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return raw;
  return formatExcelSerialDate(serial, formatCode, date1904);
}

function countFractionDigits(section: string): number {
  const cleaned = stripFormatLiterals(section);
  const dot = cleaned.indexOf(".");
  if (dot < 0) return -1;
  const frac = cleaned.slice(dot + 1).match(/^[0#?]+/)?.[0] ?? "";
  return frac.length;
}

function extractAffixes(section: string): { prefix: string; suffix: string } {
  const noBrackets = section.replace(/\[[^\]]*\]/g, "");
  const clean = noBrackets.replace(
    /"([^"]*)"|\\(.)|_./g,
    (_token, literal, escaped) => literal ?? escaped ?? " ",
  );
  const numStart = clean.search(/[0#?]/);
  if (numStart < 0) return { prefix: "", suffix: "" };
  const prefix = clean.slice(0, numStart);
  let numEnd = numStart;
  while (numEnd < clean.length && /[0#?.,]/.test(clean[numEnd] ?? "")) numEnd++;
  const suffix = clean.slice(numEnd).replace(/%/g, "");
  return { prefix, suffix };
}

function formatTrimmedDecimal(value: number, maxDecimals: number): string {
  const clamped = Math.max(0, Math.min(8, maxDecimals));
  const fixed = value.toFixed(clamped);
  if (!fixed.includes(".")) return fixed === "-0" ? "0" : fixed;
  const trimmed = fixed.replace(/\.?0+$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

function formatWithGrouping(text: string, useGrouping: boolean): string {
  if (!useGrouping) return text;
  const [intPart = "", fracPart] = text.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart !== undefined ? `${grouped}.${fracPart}` : grouped;
}

function requiredDecimalsForStep(step: number): number {
  const abs = Math.abs(step);
  if (!Number.isFinite(abs) || abs === 0 || abs >= 1) return 1;
  const needed = Math.ceil(-Math.log10(abs));
  const scaled = abs * 10 ** needed;
  const extra = Math.abs(scaled - Math.round(scaled)) > 0.05 ? 1 : 0;
  return Math.min(6, needed + extra);
}

function formatWithPattern(value: number, formatCode: string, step: number | undefined): string {
  const section = primaryFormatSection(formatCode, value);
  const isPercent = isPercentFormatCode(formatCode);
  const scaled = isPercent ? value * 100 : value;
  const scaledStep = step !== undefined ? (isPercent ? step * 100 : step) : undefined;
  const fmtDecimals = countFractionDigits(section);
  const baseDecimals = fmtDecimals >= 0 ? fmtDecimals : isPercent ? 0 : 1;
  const bump = scaledStep !== undefined && scaledStep > 0 && scaledStep < 1;
  const decimals = bump
    ? Math.max(baseDecimals, requiredDecimalsForStep(scaledStep))
    : baseDecimals;
  const useGrouping = stripFormatLiterals(section).includes(",");
  const explicitNeg = formatCode.split(";").length > 1 && value < 0;
  const absScaled = explicitNeg ? Math.abs(scaled) : scaled;
  const keepFixed = fmtDecimals >= 0 && decimals === baseDecimals;
  const body = keepFixed ? absScaled.toFixed(decimals) : formatTrimmedDecimal(absScaled, decimals);
  const { prefix, suffix } = extractAffixes(section);
  return `${prefix}${formatWithGrouping(body, useGrouping)}${isPercent ? "%" : ""}${suffix}`;
}

/** Formats a numeric value using an optional OOXML `numFmt` code, preserving tick precision when `step` is provided. */
export function formatChartNumber(
  value: number,
  formatCode?: string,
  options?: { step?: number; percentStacked?: boolean },
): string {
  if (!Number.isFinite(value)) return "";
  if (options?.percentStacked) {
    const decimals = options.step !== undefined ? requiredDecimalsForStep(options.step) : 1;
    return `${formatTrimmedDecimal(value, Math.max(1, decimals))}%`;
  }
  if (!formatCode || formatCode.toLowerCase() === "general") {
    const auto = Math.abs(value) > 0 && Math.abs(value) < 1 ? 2 : 1;
    const decimals =
      options?.step !== undefined ? Math.max(1, requiredDecimalsForStep(options.step)) : auto;
    return formatTrimmedDecimal(value, decimals);
  }
  return formatWithPattern(value, formatCode, options?.step);
}

function isWideGlyph(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60)
  );
}

/** Estimates rendered text width in pixels, using `ctx.measureText` when available and CJK-aware fallback otherwise. */
export function estimateTextWidth(
  text: string,
  fontSize: number,
  ctx?: CanvasRenderingContext2D,
): number {
  if (ctx && typeof ctx.measureText === "function") {
    const measured = ctx.measureText(text);
    if (Number.isFinite(measured?.width) && measured.width > 0) return measured.width;
  }
  let units = 0;
  for (const ch of text) {
    units += isWideGlyph(ch.codePointAt(0) ?? 0) ? 1.0 : 0.56;
  }
  return units * fontSize;
}

/** Truncates text to fit within `maxWidth` pixels, appending an ellipsis (`…`) when truncated. */
export function truncateWithEllipsis(
  text: string,
  maxWidth: number,
  fontSize: number,
  ctx?: CanvasRenderingContext2D,
): string {
  if (estimateTextWidth(text, fontSize, ctx) <= maxWidth) return text;
  const chars = [...text];
  let out = "";
  for (const ch of chars) {
    const next = `${out}${ch}`;
    if (estimateTextWidth(`${next}…`, fontSize, ctx) > maxWidth) break;
    out = next;
  }
  return out.length > 0 ? `${out.trimEnd()}…` : "…";
}

/** Splits a label into at most two lines, preferring word boundaries and balanced lengths. */
export function wrapLabelTwoLines(
  text: string,
  maxWidth: number,
  fontSize: number,
  ctx?: CanvasRenderingContext2D,
): [string, string] | null {
  if (estimateTextWidth(text, fontSize, ctx) <= maxWidth) return null;
  const trimmed = text.trim();
  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx > 0) {
    const l1 = trimmed.slice(0, spaceIdx).trim();
    const l2 = trimmed.slice(spaceIdx + 1).trim();
    if (
      estimateTextWidth(l1, fontSize, ctx) <= maxWidth &&
      estimateTextWidth(l2, fontSize, ctx) <= maxWidth
    ) {
      return [l1, l2];
    }
  }
  const chars = [...trimmed];
  if (chars.length < 4) return null;
  const mid = Math.ceil(chars.length / 2);
  const l1 = chars.slice(0, mid).join("");
  const l2 = chars.slice(mid).join("");
  if (
    estimateTextWidth(l1, fontSize, ctx) <= maxWidth &&
    estimateTextWidth(l2, fontSize, ctx) <= maxWidth
  ) {
    return [l1, l2];
  }
  return null;
}
