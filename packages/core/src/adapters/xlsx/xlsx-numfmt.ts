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

function formatWithCommasAndZeros(
  absVal: number,
  decimals: number,
  useCommas: boolean,
  minIntZeros: number,
): string {
  const fixed = absVal.toFixed(decimals);
  const [rawInt = "0", fracPart] = fixed.split(".");
  const paddedInt = rawInt.length < minIntZeros ? rawInt.padStart(minIntZeros, "0") : rawInt;
  const intOut = useCommas ? paddedInt.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : paddedInt;
  return fracPart !== undefined ? `${intOut}.${fracPart}` : intOut;
}

const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateOrTimeFormat(numFmtId: number, stripped: string, rawSection: string): boolean {
  if (DATE_FMT_IDS.has(numFmtId)) return true;
  if (/\[h+\]|\[m+\]|\[s+\]/i.test(rawSection)) return true;
  return /[ymdh]/i.test(stripped) && !/[#0?%e]/i.test(stripped);
}

/**
 * Formats an XLSX numeric cell according to its built-in or custom `numFmt` code,
 * avoiding duplicate currency symbols, preserving negative sign placement after
 * currency symbols, rendering text-only zero sections, and supporting date tokens,
 * fractions, conditional brackets, and digit masks (#485, #648, #705, #706, #710, #716).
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

  const sections = splitFormatSections(code);
  const { section, negativeHandledBySection } = pickFormatSection(sections, num);
  if (section === "") return "";

  const stripped = stripFormatDirectives(section);
  if (isDateOrTimeFormat(numFmtId, stripped, section)) {
    return formatExcelDate(num, section, date1904);
  }
  if (!/[0#?]/.test(stripped)) {
    return extractSectionAffixText(section);
  }

  const leadingSign = num < 0 && !negativeHandledBySection ? "-" : "";
  const maskResult = tryFormatDigitMask(Math.abs(num), section, leadingSign);
  if (maskResult !== null) return maskResult;

  const { prefix, suffix } = extractAffixes(section);
  const fracResult = tryFormatFraction(Math.abs(num), stripped, prefix, suffix, leadingSign);
  if (fracResult !== null) return fracResult;

  const scaleCommas = countTrailingScaleCommas(stripped);
  const cleanSuffix = scaleCommas > 0 ? suffix.replace(/^,+/, "") : suffix;
  if (/E[+-]0/i.test(stripped)) {
    const sci = formatScientific(Math.abs(num), countFractionDigits(stripped));
    return `${leadingSign}${prefix}${sci}${cleanSuffix}`;
  }
  if (stripped.includes("%")) {
    const pct = `${(Math.abs(num) * 100).toFixed(countFractionDigits(stripped))}%`;
    const pctSuffix = cleanSuffix.replace(/^%/, "");
    return `${leadingSign}${prefix}${pct}${pctSuffix}`;
  }
  const scaled = scaleCommas > 0 ? Math.abs(num) / 1000 ** scaleCommas : Math.abs(num);
  const useCommas = stripped.replace(/,+$/, "").includes(",");
  const body = formatWithCommasAndZeros(
    scaled,
    countFractionDigits(stripped),
    useCommas,
    countMinIntegerZeros(stripped),
  );
  return `${leadingSign}${prefix}${body}${cleanSuffix}`;
}
