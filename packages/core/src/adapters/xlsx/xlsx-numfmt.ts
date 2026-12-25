function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function cleanFloatText(n: number): string {
  if (!Number.isFinite(n)) return "";
  return String(Number(n.toPrecision(15)));
}

function stripFormatDirectives(code: string): string {
  return code
    .replace(/\[[^\]]*\]/g, "")
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "");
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

function extractQuotedLiterals(section: string): { prefix: string; suffix: string } {
  const firstToken = section.search(/[0#?]/);
  if (firstToken < 0) return { prefix: "", suffix: "" };
  const lastToken = Math.max(
    section.lastIndexOf("0"),
    section.lastIndexOf("#"),
    section.lastIndexOf("?"),
  );
  const grab = (slice: string) =>
    [...slice.matchAll(/"([^"]*)"|\\(.)/g)].map((m) => m[1] ?? m[2] ?? "").join("");
  return {
    prefix: grab(section.slice(0, firstToken)),
    suffix: grab(section.slice(lastToken + 1)),
  };
}

function formatElapsedTime(serial: number, lowerSection: string): string {
  const totalSec = Math.round(Math.abs(serial) * 86_400);
  const sign = serial < 0 ? "-" : "";
  const totalHours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (/\[h+\]/.test(lowerSection)) {
    return lowerSection.includes(":ss")
      ? `${sign}${totalHours}:${pad2(mins)}:${pad2(secs)}`
      : `${sign}${totalHours}:${pad2(mins)}`;
  }
  if (/\[m+\]/.test(lowerSection)) {
    const totalMins = Math.floor(totalSec / 60);
    return `${sign}${totalMins}:${pad2(secs)}`;
  }
  return `${sign}${totalSec}`;
}

function formatExcelDate(serial: number, code: string, date1904: boolean): string {
  const lowerBracket = code.toLowerCase();
  if (/\[h+\]|\[m+\]|\[s+\]/.test(lowerBracket)) {
    return formatElapsedTime(serial, lowerBracket);
  }
  const epochMs = date1904
    ? Date.UTC(1904, 0, 1) + Math.round(serial * 86_400_000)
    : Date.UTC(1900, 0, 1) + Math.round(((serial > 59 ? serial - 1 : serial) - 1) * 86_400_000);
  const dt = new Date(epochMs);
  const yyyy = dt.getUTCFullYear();
  const mm = pad2(dt.getUTCMonth() + 1);
  const dd = pad2(dt.getUTCDate());
  const hh = pad2(dt.getUTCHours());
  const min = pad2(dt.getUTCMinutes());
  const sec = pad2(dt.getUTCSeconds());
  const lower = stripFormatDirectives(code).toLowerCase();
  const hasDate = /[yd]/.test(lower);
  const hasHour = /h/.test(lower);
  const hasSec = /s/.test(lower);
  if (hasDate && hasHour) return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  if (hasHour) return hasSec ? `${hh}:${min}:${sec}` : `${hh}:${min}`;
  if (!hasDate && /m/.test(lower) && hasSec) return `${min}:${sec}`;
  return `${yyyy}-${mm}-${dd}`;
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

function pickSection(
  sections: string[],
  num: number,
): { section: string; negativeHandledBySection: boolean } {
  if (num < 0 && sections.length >= 2) {
    return { section: sections[1] ?? "", negativeHandledBySection: true };
  }
  if (num === 0 && sections.length >= 3) {
    return { section: sections[2] ?? "", negativeHandledBySection: true };
  }
  return { section: sections[0] ?? "", negativeHandledBySection: false };
}

function isDateOrTimeFormat(numFmtId: number, stripped: string, rawSection: string): boolean {
  const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
  if (DATE_FMT_IDS.has(numFmtId)) return true;
  if (/\[h+\]|\[m+\]|\[s+\]/i.test(rawSection)) return true;
  return /[ymdh]/i.test(stripped) && !/[#0%e]/i.test(stripped);
}

function applyNegativeWrapper(
  body: string,
  section: string,
  num: number,
  negativeHandled: boolean,
): string {
  if (num >= 0) return body;
  if (negativeHandled) {
    const clean = section.replace(/\[[^\]]*\]/g, "");
    if (clean.includes("(") && clean.includes(")")) return `(${body})`;
    if (clean.trimStart().startsWith("-")) return `-${body}`;
    return body;
  }
  return `-${body}`;
}

/** Formats an XLSX numeric cell according to its built-in or custom `numFmt` code (#485, #648). */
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
  const { section, negativeHandledBySection } = pickSection(sections, num);
  if (section === "") return "";
  const stripped = stripFormatDirectives(section);
  if (isDateOrTimeFormat(numFmtId, stripped, section)) {
    return formatExcelDate(num, section, date1904);
  }
  const { prefix, suffix } = extractQuotedLiterals(section);
  if (/E[+-]0/i.test(stripped)) {
    const sci = formatScientific(Math.abs(num), countFractionDigits(stripped));
    return applyNegativeWrapper(`${prefix}${sci}${suffix}`, section, num, negativeHandledBySection);
  }
  if (stripped.includes("%")) {
    const pct = `${(Math.abs(num) * 100).toFixed(countFractionDigits(stripped))}%`;
    return applyNegativeWrapper(`${prefix}${pct}${suffix}`, section, num, negativeHandledBySection);
  }
  const scaleCommas = countTrailingScaleCommas(stripped);
  const scaled = scaleCommas > 0 ? Math.abs(num) / 1000 ** scaleCommas : Math.abs(num);
  const currency = extractCurrencySymbol(section);
  const useCommas = stripped.replace(/,+$/, "").includes(",");
  const decimals = countFractionDigits(stripped);
  const minZeros = countMinIntegerZeros(stripped);
  const body = `${currency}${formatWithCommasAndZeros(scaled, decimals, useCommas, minZeros)}`;
  return applyNegativeWrapper(`${prefix}${body}${suffix}`, section, num, negativeHandledBySection);
}
