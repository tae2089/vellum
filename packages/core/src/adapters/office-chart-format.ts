import { generalNumber } from "./xlsx/xlsx-exponent.js";
import { formatXlsxNumber, isXlsxDateFormatCode } from "./xlsx/xlsx-numfmt.js";

const CHART_FORMAT_ID = 164;
const MAX_TICK_DECIMALS = 6;
const NO_BUILTIN_FORMATS = new Map<number, string>();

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

/** Returns true when an Excel `numFmt` format code represents a percentage. */
export function isPercentFormatCode(formatCode: string | undefined): boolean {
  if (!formatCode || formatCode.toLowerCase() === "general") return false;
  const cleaned = stripFormatLiterals(formatCode.split(";")[0] ?? formatCode);
  return cleaned.includes("%");
}

function formatChartCode(value: number, code: string, date1904: boolean | undefined): string {
  return formatXlsxNumber(
    String(value),
    CHART_FORMAT_ID,
    new Map([[CHART_FORMAT_ID, code]]),
    NO_BUILTIN_FORMATS,
    date1904,
  );
}

/** Formats an Excel date serial number via the same formatter as a worksheet cell. */
export function formatExcelSerialDate(
  serial: number,
  formatCode: string,
  date1904 = false,
): string {
  return Number.isFinite(serial) ? formatChartCode(serial, formatCode, date1904) : "";
}

/** Converts numeric date categories while keeping text and non-date category labels original. */
export function formatChartCategory(
  raw: string,
  formatCode: string | undefined,
  date1904 = false,
): string {
  if (!formatCode) return raw;
  const trimmed = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed) || !isXlsxDateFormatCode(formatCode)) return raw;
  const serial = Number(trimmed);
  return Number.isFinite(serial) ? formatExcelSerialDate(serial, formatCode, date1904) : raw;
}

function formatTrimmedDecimal(value: number, maxDecimals: number): string {
  const clamped = Math.max(0, Math.min(8, maxDecimals));
  const fixed = value.toFixed(clamped);
  if (!fixed.includes(".")) return fixed === "-0" ? "0" : fixed;
  const trimmed = fixed.replace(/\.?0+$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

function requiredDecimalsForStep(step: number): number {
  const abs = Math.abs(step);
  if (!Number.isFinite(abs) || abs === 0 || abs >= 1) return 1;
  const needed = Math.ceil(-Math.log10(abs));
  const scaled = abs * 10 ** needed;
  const extra = Math.abs(scaled - Math.round(scaled)) > 0.05 ? 1 : 0;
  return Math.min(MAX_TICK_DECIMALS, needed + extra);
}

/** Preserve the displayed interval's precision while allowing compact exponent notation. */
function formatFineTick(value: number, step: number): string {
  // Use Excel's significant digits to avoid exposing floating-point noise from display-unit division.
  const [mantissa, exponent = "0"] = generalNumber(step).split("E");
  const fractionalDigits = mantissa?.split(".")[1]?.length ?? 0;
  const decimals = Math.max(-Math.floor(Math.log10(step)), fractionalDigits - Number(exponent));
  // Beyond toFixed's supported precision, the shortest round-trip string still distinguishes numbers.
  return decimals <= 100 ? String(Number(value.toFixed(decimals))) : String(value);
}

/** Ticks can be closer than the precision of their simple number format. */
function formatWithTickPrecision(formatCode: string, step: number | undefined): string {
  if (step === undefined) return formatCode;
  const match = /^([#0?]+(?:,[#0?]+)*)(?:\.([#0?]+))?(%)?$/.exec(formatCode);
  const integer = match?.[1];
  if (!integer) return formatCode;
  const decimals = match[2] ?? "";
  const percent = match[3] ?? "";
  const scaledStep = percent ? step * 100 : step;
  if (!(scaledStep > 0 && scaledStep < 1)) return formatCode;
  const extra = requiredDecimalsForStep(scaledStep) - decimals.length;
  return extra > 0 ? `${integer}.${decimals}${"#".repeat(extra)}${percent}` : formatCode;
}

/** Formats a numeric value using an optional OOXML `numFmt` code, preserving tick precision when `step` is provided. */
export function formatChartNumber(
  value: number,
  formatCode?: string,
  options?: { step?: number; percentStacked?: boolean; date1904?: boolean | undefined },
): string {
  if (!Number.isFinite(value)) return "";
  if (options?.percentStacked) {
    const decimals = options.step !== undefined ? requiredDecimalsForStep(options.step) : 1;
    return `${formatTrimmedDecimal(value, Math.max(1, decimals))}%`;
  }
  if (!formatCode || formatCode.toLowerCase() === "general") {
    const step = options?.step;
    if (step !== undefined && step > 0 && step < 10 ** -MAX_TICK_DECIMALS)
      return formatFineTick(value, step);
    const auto = Math.abs(value) > 0 && Math.abs(value) < 1 ? 2 : 1;
    const decimals = step !== undefined ? Math.max(1, requiredDecimalsForStep(step)) : auto;
    return formatTrimmedDecimal(value, decimals);
  }
  // The cell formatter drops accounting padding; on a chart it aligns isolated tick labels.
  const padded = formatCode.replace(/"[^"]*"|\\.|_./g, (token) =>
    token.startsWith("_") ? '" "' : token,
  );
  const code = formatWithTickPrecision(padded, options?.step);
  return formatChartCode(value, code, options?.date1904);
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
