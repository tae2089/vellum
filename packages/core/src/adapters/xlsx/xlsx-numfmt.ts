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
    } else if (ch === "#") {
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

function formatWithCommasAndZeros(
  absVal: number,
  maxDecimals: number,
  minFracZeros: number,
  useCommas: boolean,
  minIntZeros: number,
): string {
  const fixed = absVal.toFixed(maxDecimals);
  const [rawInt = "0", rawFrac] = fixed.split(".");
  const paddedInt = rawInt.length < minIntZeros ? rawInt.padStart(minIntZeros, "0") : rawInt;
  const intOut = useCommas ? paddedInt.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : paddedInt;
  if (rawFrac === undefined) return intOut;
  let fracPart = rawFrac;
  while (fracPart.length > minFracZeros && fracPart.endsWith("0")) {
    fracPart = fracPart.slice(0, -1);
  }
  return fracPart.length > 0 ? `${intOut}.${fracPart}` : intOut;
}

const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateOrTimeFormat(numFmtId: number, stripped: string, rawSection: string): boolean {
  if (DATE_FMT_IDS.has(numFmtId)) return true;
  if (/\[h+\]|\[m+\]|\[s+\]/i.test(rawSection)) return true;
  const noFracSec = stripped.replace(/\.0+/g, "");
  return /[ymdh]/i.test(noFracSec) && !/[#0?%e]/i.test(noFracSec);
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
  if (stripped.includes("%")) {
    const pct = `${(absVal * 100).toFixed(countFractionDigits(stripped))}%`;
    return `${leadingSign}${prefix}${pct}${cleanSuffix.replace(/^%/, "")}`;
  }
  const scaled = scaleCommas > 0 ? absVal / 1000 ** scaleCommas : absVal;
  const { minZeros, maxDigits } = countFractionDigitBounds(stripped);
  const body = formatWithCommasAndZeros(
    scaled,
    maxDigits,
    minZeros,
    stripped.replace(/,+$/, "").includes(","),
    countMinIntegerZeros(stripped),
  );
  return `${leadingSign}${prefix}${body}${cleanSuffix}`;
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
  if (!rawValue) return "";
  const num = Number(rawValue);
  if (!Number.isFinite(num)) return rawValue;
  if (numFmtId === undefined || numFmtId === 0) return cleanFloatText(num);
  const code = customFormats.get(numFmtId) ?? builtinFormats.get(numFmtId);
  if (!code) return cleanFloatText(num);

  const { section, negativeHandledBySection } = pickFormatSection(splitFormatSections(code), num);
  if (section === "") return "";
  const stripped = stripFormatDirectives(section);
  if (isDateOrTimeFormat(numFmtId, stripped, section)) {
    return formatExcelDate(num, section, date1904);
  }
  const leadingSign = num < 0 && !negativeHandledBySection ? "-" : "";
  if (!/[0#?]/.test(stripped)) {
    return /\bgeneral\b/i.test(stripped) || stripped.includes("@")
      ? formatGeneralOrAtSection(section, cleanFloatText(Math.abs(num)), leadingSign)
      : extractSectionAffixText(section);
  }
  return formatNumericBody(Math.abs(num), section, stripped, leadingSign);
}
