import { extractNumFmtColor } from "./xlsx-colors.js";
import { formatExcelDate } from "./xlsx-numfmt-date.js";
import {
  extractSectionAffixText,
  pickFormatSection,
  tryFormatDigitMask,
  tryFormatFraction,
} from "./xlsx-numfmt-special.js";

function cleanFloatText(n: number): string {
  if (!Number.isFinite(n)) return "";
  return String(Number(n.toPrecision(15)));
}

function stripFormatDirectives(code: string): string {
  return code
    .replace(/\[[^\]]*\]/g, "")
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/_[^\s]?|\*./g, "");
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

function countTrailingScaleCommas(section: string): number {
  const match = /([0#?])(,+)(?=[^0#?,]|$)/.exec(section);
  return match?.[2]?.length ?? 0;
}

function splitFormatSections(code: string): string[] {
  const sections: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i] ?? "";
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === ";" && !inQuotes) {
      sections.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  sections.push(cur);
  return sections;
}

function extractAffixes(section: string): { prefix: string; suffix: string } {
  const firstToken = findFirstNumericTokenIndex(section);
  if (firstToken < 0) return { prefix: "", suffix: "" };
  const lastToken = findLastNumericTokenIndex(section);
  return {
    prefix: extractSectionAffixText(section.slice(0, firstToken)),
    suffix: extractSectionAffixText(section.slice(lastToken + 1)),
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

function formatScientific(num: number, decimals: number): string {
  if (num === 0) return `0${decimals > 0 ? `.${"0".repeat(decimals)}` : ""}E+00`;
  const expStr = Math.abs(num).toExponential(decimals);
  const [mant = "0", expPart = "0"] = expStr.split("e");
  const expNum = Number.parseInt(expPart, 10);
  const expSign = expNum >= 0 ? "+" : "-";
  return `${mant}E${expSign}${String(Math.abs(expNum)).padStart(2, "0")}`;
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
  if (/^general\b/i.test(section.slice(i))) return { text: absText, next: i + 7 };
  if (ch === "@") return { text: absText, next: i + 1 };
  return { text: ch, next: i + 1 };
}

function formatGeneralOrAtSection(section: string, absText: string, leadingSign: string): string {
  const parts: string[] = [];
  let i = 0;
  while (i < section.length) {
    const step = readGeneralToken(section, i, absText);
    parts.push(step.text);
    i = step.next;
  }
  return `${leadingSign}${parts.join("")}`;
}

function expandPlainDecimal(absVal: number): { intDigits: string; fracDigits: string } {
  const raw = absVal
    .toPrecision(15)
    .replace(/(\.\d*?)0+(?=[eE]|$)/, "$1")
    .replace(/\.(?=[eE]|$)/, "");
  const expMatch = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(raw);
  if (!expMatch) {
    const [intPart = "0", fracPart = ""] = raw.split(".");
    return { intDigits: intPart, fracDigits: fracPart };
  }
  const digits = `${expMatch[1] ?? "0"}${expMatch[2] ?? ""}`;
  const shift = (expMatch[1] ?? "0").length + Number.parseInt(expMatch[3] ?? "0", 10);
  if (shift <= 0) {
    return { intDigits: "0", fracDigits: `${"0".repeat(-shift)}${digits}` };
  }
  if (shift >= digits.length) {
    return { intDigits: `${digits}${"0".repeat(shift - digits.length)}`, fracDigits: "" };
  }
  return { intDigits: digits.slice(0, shift), fracDigits: digits.slice(shift) };
}

function roundDecimalHalfUp(absVal: number, maxDecimals: number): [string, string] {
  if (absVal === 0) return ["0", maxDecimals > 0 ? "0".repeat(maxDecimals) : ""];
  const { intDigits, fracDigits } = expandPlainDecimal(absVal);
  const paddedFrac = fracDigits.padEnd(maxDecimals + 1, "0");
  const all = (intDigits + paddedFrac.slice(0, maxDecimals)).split("");
  const roundDigit = Number(paddedFrac[maxDecimals] ?? "0");
  if (roundDigit >= 5) {
    let carry = 1;
    for (let i = all.length - 1; i >= 0 && carry > 0; i--) {
      const sum = Number(all[i] ?? "0") + carry;
      all[i] = String(sum % 10);
      carry = sum >= 10 ? 1 : 0;
    }
    if (carry > 0) all.unshift("1");
  }
  const splitIdx = all.length - maxDecimals;
  const outInt =
    all
      .slice(0, splitIdx)
      .join("")
      .replace(/^0+(?=\d)/, "") || "0";
  return [outInt, maxDecimals > 0 ? all.slice(splitIdx).join("") : ""];
}

function formatWithCommasAndZeros(
  absVal: number,
  maxDecimals: number,
  minFracZeros: number,
  useCommas: boolean,
  minIntZeros: number,
): string {
  const [rawInt, rawFrac] = roundDecimalHalfUp(absVal, maxDecimals);
  const paddedInt = rawInt.length < minIntZeros ? rawInt.padStart(minIntZeros, "0") : rawInt;
  const intOut = useCommas ? paddedInt.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : paddedInt;
  if (maxDecimals === 0 || rawFrac === "") return intOut;
  let fracPart = rawFrac;
  while (fracPart.length > minFracZeros && fracPart.endsWith("0")) {
    fracPart = fracPart.slice(0, -1);
  }
  return fracPart.length > 0 ? `${intOut}.${fracPart}` : intOut;
}

const DATE_FMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57, 58,
]);

function isDateOrTimeFormat(numFmtId: number, stripped: string, rawSection: string): boolean {
  if (DATE_FMT_IDS.has(numFmtId)) return true;
  if (/\[h+\]|\[m+\]|\[s+\]/i.test(rawSection)) return true;
  if (/aaa|오전\/오후/i.test(stripped)) return true;
  const noFracSec = stripped.replace(/\.0+/g, "");
  return /[ymdhs]/i.test(noFracSec) && !/[#0?%e]/i.test(noFracSec);
}

function formatNumericBody(
  absVal: number,
  section: string,
  stripped: string,
  leadingSign: string,
): string {
  const { prefix, suffix } = extractAffixes(section);
  const scaleCommas = countTrailingScaleCommas(stripped);
  const cleanSuffix = scaleCommas > 0 ? suffix.replace(/^,+/, "") : suffix;
  if (/E[+-]0/i.test(stripped)) {
    return `${leadingSign}${prefix}${formatScientific(absVal, countFractionDigits(stripped))}${cleanSuffix}`;
  }
  const maskResult = tryFormatDigitMask(absVal, section, leadingSign);
  if (maskResult !== null) return maskResult;

  const fracAffixes = extractFractionAffixes(section);
  if (fracAffixes) {
    const fracResult = tryFormatFraction(
      absVal,
      stripped,
      fracAffixes.prefix,
      fracAffixes.suffix,
      leadingSign,
    );
    if (fracResult !== null) return fracResult;
  }
  const useCommas = stripped.replace(/,+$/, "").includes(",");
  const { minZeros, maxDigits } = countFractionDigitBounds(stripped);
  if (stripped.includes("%")) {
    const pctBody = formatWithCommasAndZeros(
      absVal * 100,
      maxDigits,
      minZeros,
      useCommas,
      countMinIntegerZeros(stripped),
    );
    return `${leadingSign}${prefix}${pctBody}%${cleanSuffix.replace(/^%/, "")}`;
  }
  const scaled = scaleCommas > 0 ? absVal / 1000 ** scaleCommas : absVal;
  if (scaled === 0 && !stripped.includes("0")) {
    return `${leadingSign}${prefix}${cleanSuffix}`;
  }
  const body = formatWithCommasAndZeros(
    scaled,
    maxDigits,
    minZeros,
    useCommas,
    countMinIntegerZeros(stripped),
  );
  return `${leadingSign}${prefix}${body}${cleanSuffix}`;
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
): { text: string; color?: string } {
  if (!rawValue) return { text: "" };
  const num = Number(rawValue);
  if (!Number.isFinite(num)) return { text: rawValue };
  if (numFmtId === undefined || numFmtId === 0) return { text: cleanFloatText(num) };
  const code = customFormats.get(numFmtId) ?? builtinFormats.get(numFmtId);
  if (!code) return { text: cleanFloatText(num) };

  const { section, negativeHandledBySection } = pickFormatSection(splitFormatSections(code), num);
  if (section === "") return { text: "" };
  const color = extractNumFmtColor(section, indexedColors);
  const stripped = stripFormatDirectives(section);
  if (isDateOrTimeFormat(numFmtId, stripped, section)) {
    return { text: formatExcelDate(num, section, date1904), ...(color ? { color } : {}) };
  }
  const leadingSign = num < 0 && !negativeHandledBySection ? "-" : "";
  const text = !/[0#?]/.test(stripped)
    ? /\bgeneral\b/i.test(stripped) || stripped.includes("@")
      ? formatGeneralOrAtSection(section, cleanFloatText(Math.abs(num)), leadingSign)
      : extractSectionAffixText(section)
    : formatNumericBody(Math.abs(num), section, stripped, leadingSign);
  return { text, ...(color ? { color } : {}) };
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
): { text: string; color?: string } {
  if (numFmtId === undefined || numFmtId === 0) return { text: rawText };
  const code = customFormats.get(numFmtId) ?? builtinFormats.get(numFmtId);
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
  return { text: formatGeneralOrAtSection(section, rawText, ""), ...(color ? { color } : {}) };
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
