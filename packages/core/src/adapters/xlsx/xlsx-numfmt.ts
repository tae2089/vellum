import { markFill, takeFill, type XlsxFill } from "./xlsx-cell/fill-char.js";
import { extractNumFmtColor } from "./xlsx-colors.js";
import { formatScientific, generalNumber } from "./xlsx-exponent.js";
import { dbNumber, normalizeNumberLocale, numberTextFormatter } from "./xlsx-locale.js";
import { formatExcelDate, isDateOrTimeFormat } from "./xlsx-numfmt-date.js";
import { formatGeneralNumber } from "./xlsx-numfmt-general.js";
import {
  advanceFormatLiteral,
  resolveValidatedNumFmt,
  validateXlsxNumFmtCode,
} from "./xlsx-numfmt-limits.js";
import { roundDecimalHalfUp } from "./xlsx-numfmt-round.js";
import {
  extractSectionAffixText,
  pickFormatSection,
  splitFormatSections,
  tryFormatDigitMask,
  tryFormatFraction,
} from "./xlsx-numfmt-special.js";

/** A displayed value with its section colour and the place of its fill character. */
export interface XlsxFormatted {
  text: string;
  color?: string;
  fill?: XlsxFill;
}

function stripFormatDirectives(code: string): string {
  let stripped = "";
  for (let i = 0; i < code.length; ) {
    const next = advanceFormatLiteral(code, i);
    if (next !== null) i = next;
    else stripped += code[i++];
  }
  return stripped;
}

function normalizeNumericSection(mask: string) {
  const { section: normalized, dbNum1 } = normalizeNumberLocale(mask);
  return { section: markFill(normalized), dbNum1 };
}

/** Checks numeric sections of a custom code using the same date detection as cells. */
export function isXlsxDateFormatCode(code: string): boolean {
  if (!validateXlsxNumFmtCode(code).valid) return false;
  return splitFormatSections(code)
    .slice(0, 3)
    .some((mask) => {
      const { section } = normalizeNumericSection(mask);
      return isDateOrTimeFormat(undefined, stripFormatDirectives(section), section);
    });
}

function countFractionDigitBounds(section: string): { minZeros: number; maxDigits: number } {
  const dot = section.indexOf(".");
  if (dot < 0) return { minZeros: 0, maxDigits: 0 };
  let minZeros = 0;
  let maxDigits = 0;
  for (const ch of section.slice(dot + 1)) {
    if (ch === "0") {
      maxDigits += 1;
      minZeros = maxDigits;
    } else if (ch === "#" || ch === "?") {
      maxDigits += 1;
    } else {
      break;
    }
  }
  return { minZeros, maxDigits };
}

function countFractionDigits(section: string): number {
  return countFractionDigitBounds(section).maxDigits;
}

function countMinIntegerZeros(section: string): number {
  const intPart = section.split(".")[0] ?? section;
  let count = 0;
  for (const ch of intPart) {
    if (ch === "0") count += 1;
  }
  return count;
}

function numericScale(stripped: string) {
  const match = /([0#?])(,+)(?=[^0#?,]|$)/.exec(stripped);
  const commaCount = match?.[2]?.length ?? 0;
  const start = (match?.index ?? 0) + 1;
  const mask = match ? stripped.slice(0, start) + stripped.slice(start + commaCount) : stripped;
  const percentage = stripped.split("%").length - 1;
  return { mask, commaCount, power: 2 * percentage - 3 * commaCount };
}

function extractAffixes(
  section: string,
  scaledByComma: boolean,
): { prefix: string; suffix: string } {
  const firstToken = findFirstNumericTokenIndex(section);
  if (firstToken < 0) return { prefix: "", suffix: "" };
  const lastToken = findLastNumericTokenIndex(section);
  const suffix = section.slice(lastToken + 1);
  return {
    prefix: extractSectionAffixText(section.slice(0, firstToken)),
    suffix: extractSectionAffixText(scaledByComma ? suffix.replace(/^,+/, "") : suffix),
  };
}

function findFirstNumericTokenIndex(section: string): number {
  let i = 0;
  while (i < section.length) {
    const ch = section[i] ?? "";
    if (ch === "[") {
      const end = section.indexOf("]", i + 1);
      i = end >= 0 ? end + 1 : section.length;
      continue;
    }
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      i = end >= 0 ? end + 1 : section.length;
      continue;
    }
    if (ch === "\\" || ch === "_" || ch === "*") {
      i += 2;
      continue;
    }
    if (ch === "0" || ch === "#" || ch === "?") return i;
    i += 1;
  }
  return -1;
}

function findLastNumericTokenIndex(section: string): number {
  let last = -1;
  let i = 0;
  while (i < section.length) {
    const ch = section[i] ?? "";
    if (ch === "[") {
      const end = section.indexOf("]", i + 1);
      i = end >= 0 ? end + 1 : section.length;
      continue;
    }
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      i = end >= 0 ? end + 1 : section.length;
      continue;
    }
    if (ch === "\\" || ch === "_" || ch === "*") {
      i += 2;
      continue;
    }
    if (ch === "0" || ch === "#" || ch === "?") last = i;
    i += 1;
  }
  return last;
}

function extractFractionAffixes(section: string): { prefix: string; suffix: string } | null {
  const firstToken = findFirstNumericTokenIndex(section);
  if (firstToken < 0) return null;
  const fracRe = /[?0#]+\s*\/\s*(?:[?0#]+|\d+)/g;
  const rest = section.slice(firstToken);
  const m = fracRe.exec(rest);
  if (!m || m.index === undefined) return null;
  const endIdx = firstToken + m.index + m[0].length;
  return {
    prefix: extractSectionAffixText(section.slice(0, firstToken)),
    suffix: extractSectionAffixText(section.slice(endIdx)),
  };
}

function readGeneralToken(
  section: string,
  i: number,
  absText: string,
  generalText: string,
): { text: string; next: number } {
  const ch = section[i] ?? "";
  if (ch === "[") {
    const end = section.indexOf("]", i + 1);
    const inner = end >= 0 ? section.slice(i + 1, end) : "";
    const cur = /^\$([^\]-]+)(?:-.*)?$/.exec(inner)?.[1] ?? "";
    return { text: cur, next: end >= 0 ? end + 1 : section.length };
  }
  if (ch === '"') {
    const end = section.indexOf('"', i + 1);
    return {
      text: end >= 0 ? section.slice(i + 1, end) : section.slice(i + 1),
      next: end >= 0 ? end + 1 : section.length,
    };
  }
  if (ch === "\\") return { text: section[i + 1] ?? "", next: i + 2 };
  if (ch === "_" || ch === "*") return { text: "", next: i + 2 };
  if (/^general\b/i.test(section.slice(i))) return { text: generalText, next: i + 7 };
  if (ch === "@") return { text: absText, next: i + 1 };
  return { text: ch, next: i + 1 };
}

function formatGeneralOrAtSection(
  section: string,
  absText: string,
  leadingSign: string,
  generalText = absText,
): string {
  const parts: string[] = [];
  let i = 0;
  while (i < section.length) {
    const step = readGeneralToken(section, i, absText, generalText);
    parts.push(step.text);
    i = step.next;
  }
  return `${leadingSign}${parts.join("")}`;
}

function formatNumberAsGeneral(
  section: string,
  absVal: number,
  leadingSign: string,
  dbNum1: boolean,
): string {
  const full = generalNumber(absVal);
  // Ideographic digits cannot spell an exponent, so `[DBNum1]` keeps every digit.
  if (dbNum1) return formatGeneralOrAtSection(section, dbNumber(full), leadingSign);
  return formatGeneralOrAtSection(section, full, leadingSign, formatGeneralNumber(absVal));
}

function formatWithCommasAndZeros(
  absVal: number,
  maxDecimals: number,
  minFracZeros: number,
  useCommas: boolean,
  minIntZeros: number,
): string {
  const [rawInt, rawFrac] = roundDecimalHalfUp(absVal, maxDecimals);
  // `#` and `?` show no digit for an integer part of zero, so `#.##` turns 0.47 into `.47`.
  const paddedInt = rawInt === "0" && minIntZeros === 0 ? "" : rawInt.padStart(minIntZeros, "0");
  const intOut = useCommas ? paddedInt.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : paddedInt;
  if (maxDecimals === 0) return intOut;
  let fracPart = rawFrac;
  while (fracPart.length > minFracZeros && fracPart.endsWith("0")) {
    fracPart = fracPart.slice(0, -1);
  }
  // The written decimal point stays even when every optional digit after it is empty (#2844).
  return `${intOut}.${fracPart}`;
}

function formatNumericBody(
  absVal: number,
  section: string,
  stripped: string,
  leadingSign: string,
  format: (text: string) => string,
): string {
  const { mask, commaCount, power } = numericScale(stripped);
  const { prefix, suffix } = extractAffixes(section, commaCount > 0);
  if (/E[+-]0/i.test(mask)) {
    const body = formatScientific(absVal, mask, countFractionDigits(mask), power);
    return `${leadingSign}${prefix}${format(body)}${suffix}`;
  }
  const maskResult = tryFormatDigitMask(roundDecimalHalfUp(absVal, 0)[0], section, format);
  if (maskResult !== null) return leadingSign + maskResult;

  const fracAffixes = extractFractionAffixes(section);
  if (fracAffixes) {
    const fracResult = tryFormatFraction(absVal, stripped);
    if (fracResult !== null)
      return `${leadingSign}${fracAffixes.prefix}${format(fracResult)}${fracAffixes.suffix}`;
  }
  const useCommas = mask.replace(/,+$/, "").includes(",");
  const { minZeros, maxDigits } = countFractionDigitBounds(mask);
  const scaled = absVal * 10 ** power;
  const body = formatWithCommasAndZeros(
    scaled,
    maxDigits,
    minZeros,
    useCommas,
    countMinIntegerZeros(mask),
  );
  return `${leadingSign}${prefix}${format(body)}${suffix}`;
}

/**
 * Formats an XLSX numeric cell and extracts any section color directive (`[Red]`, `[ColorN]`) (#1593).
 */
export function formatXlsxNumberWithColor(
  rawValue: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  builtinFormats: ReadonlyMap<number, string>,
  date1904 = false,
  indexedColors?: readonly string[],
): XlsxFormatted {
  if (!rawValue) return { text: "" };
  const num = Number(rawValue);
  if (!Number.isFinite(num)) return { text: rawValue };
  const code = resolveValidatedNumFmt(numFmtId, customFormats, builtinFormats);
  if (!code || numFmtId === undefined) return { text: formatGeneralNumber(num) };

  const { section: mask, negativeHandledBySection } = pickFormatSection(
    splitFormatSections(code),
    num,
  );
  const { section, dbNum1 } = normalizeNumericSection(mask);
  if (section === "") return { text: "" };
  const color = extractNumFmtColor(section, indexedColors);
  const stripped = stripFormatDirectives(section);
  if (isDateOrTimeFormat(numFmtId, stripped, section)) {
    const serial = date1904 && negativeHandledBySection ? Math.abs(num) : num;
    const date = formatExcelDate(serial, section, date1904);
    return { ...takeFill(date), ...(color ? { color } : {}) };
  }
  const leadingSign = num < 0 && !negativeHandledBySection ? "-" : "";
  const text = !/[0#?]/.test(stripped)
    ? /\bgeneral\b/i.test(stripped) || stripped.includes("@")
      ? formatNumberAsGeneral(section, Math.abs(num), leadingSign, dbNum1)
      : extractSectionAffixText(section)
    : formatNumericBody(Math.abs(num), section, stripped, leadingSign, numberTextFormatter(dbNum1));
  return { ...takeFill(text), ...(color ? { color } : {}) };
}

/**
 * Applies the text section (4th section or single `@` section) to text cells,
 * honoring `;;;` hiding and `[Color]` directives (#1459, #1593).
 */
export function formatXlsxText(
  rawText: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  builtinFormats: ReadonlyMap<number, string>,
  indexedColors?: readonly string[],
): XlsxFormatted {
  const code = resolveValidatedNumFmt(numFmtId, customFormats, builtinFormats);
  if (!code) return { text: rawText };
  const sections = splitFormatSections(code);
  const section =
    sections.length >= 4
      ? (sections[3] ?? "")
      : sections.length === 1 && stripFormatDirectives(sections[0] ?? "").includes("@")
        ? (sections[0] ?? "")
        : null;
  if (section === null) return { text: rawText };
  if (section === "") return { text: "" };
  const color = extractNumFmtColor(section, indexedColors);
  const text = formatGeneralOrAtSection(markFill(section), rawText, "");
  return { ...takeFill(text), ...(color ? { color } : {}) };
}

/**
 * Formats an XLSX numeric cell according to its built-in or custom `numFmt` code (#485, #648, #705, #706, #710, #716, #881, #889–#891).
 */
export function formatXlsxNumber(
  rawValue: string,
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  builtinFormats: ReadonlyMap<number, string>,
  date1904 = false,
): string {
  return formatXlsxNumberWithColor(rawValue, numFmtId, customFormats, builtinFormats, date1904)
    .text;
}
