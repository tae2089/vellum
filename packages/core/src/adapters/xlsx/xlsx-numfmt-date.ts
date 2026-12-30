import { eraToken, hasDbNum1, numberTextFormatter } from "./xlsx-locale.js";
import { type DateNames, resolveDateNames } from "./xlsx-numfmt-date-names.js";
import { joinNumberParts } from "./xlsx-numfmt-special.js";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

const MONTH_SHORT = [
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
];

const MONTH_LONG = [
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
];

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const KO_DAY_SHORT = ["일", "월", "화", "수", "목", "금", "토"];
const KO_DAY_LONG = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];

type DateToken = { kind: "lit"; text: string } | { kind: "code"; raw: string; lower: string };
type NumberText = ReturnType<typeof numberTextFormatter>;

function readQuotedOrEscaped(section: string, i: number): { text: string; next: number } | null {
  const ch = section[i] ?? "";
  if (ch === '"') {
    const end = section.indexOf('"', i + 1);
    return end >= 0
      ? { text: section.slice(i + 1, end), next: end + 1 }
      : { text: section.slice(i + 1), next: section.length };
  }
  if (ch === "\\") {
    return { text: section[i + 1] ?? "", next: Math.min(section.length, i + 2) };
  }
  if (ch === "_") return { text: " ", next: Math.min(section.length, i + 2) };
  if (ch === "*") return { text: "", next: Math.min(section.length, i + 2) };
  return null;
}

function readDateWordToken(section: string, i: number): { token: DateToken; next: number } {
  const slice = section.slice(i);
  const ampm = /^(?:오전\/오후|am\/pm|a\/p)/i.exec(slice);
  if (ampm?.[0]) {
    return {
      token: { kind: "code", raw: ampm[0], lower: ampm[0].toLowerCase() },
      next: i + ampm[0].length,
    };
  }
  const fracSec = /^\.0+/.exec(slice);
  if (fracSec?.[0]) {
    return {
      token: { kind: "code", raw: fracSec[0], lower: fracSec[0] },
      next: i + fracSec[0].length,
    };
  }
  const ch = section[i] ?? "";
  if (/[ymdhsage]/i.test(ch)) {
    const lc = ch.toLowerCase();
    let j = i + 1;
    while (j < section.length && (section[j] ?? "").toLowerCase() === lc) j += 1;
    const raw = section.slice(i, j);
    return { token: { kind: "code", raw, lower: raw.toLowerCase() }, next: j };
  }
  return { token: { kind: "lit", text: ch }, next: i + 1 };
}

const ELAPSED_TOKEN = /^\[(?:h+|m+|s+)\]$/;

function tokenizeDateFormat(section: string): DateToken[] {
  const tokens: DateToken[] = [];
  let i = 0;
  while (i < section.length) {
    const ch = section[i] ?? "";
    if (ch === "[") {
      const end = section.indexOf("]", i + 1);
      if (end >= 0) {
        const raw = section.slice(i, end + 1);
        const lower = raw.toLowerCase();
        if (ELAPSED_TOKEN.test(lower)) {
          tokens.push({ kind: "code", raw, lower });
        }
        i = end + 1;
        continue;
      }
    }
    const special = readQuotedOrEscaped(section, i);
    if (special) {
      if (special.text) tokens.push({ kind: "lit", text: special.text });
      i = special.next;
      continue;
    }
    const { token, next } = readDateWordToken(section, i);
    tokens.push(token);
    i = next;
  }
  return tokens;
}

function hasElapsedToken(tokens: readonly DateToken[]): boolean {
  return tokens.some((token) => token.kind === "code" && ELAPSED_TOKEN.test(token.lower));
}

function isMinuteContext(tokens: DateToken[], idx: number): boolean {
  for (let i = idx - 1; i >= 0; i--) {
    const tok = tokens[i];
    if (tok?.kind === "code") {
      if (tok.lower.startsWith("h")) return true;
      break;
    }
  }
  for (let i = idx + 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok?.kind === "code") {
      if (tok.lower.startsWith("s")) return true;
      break;
    }
  }
  return false;
}

function formatMonthOrMinute(
  tok: string,
  isMinute: boolean,
  monthIdx: number,
  min: number,
  names: DateNames | null,
): string {
  if (isMinute) return tok.length >= 2 ? pad2(min) : String(min);
  const long = (names?.monthLong ?? MONTH_LONG)[monthIdx] ?? "";
  if (tok.length >= 5) return long.slice(0, 1);
  if (tok.length === 4) return long;
  if (tok.length === 3) return (names?.monthShort ?? MONTH_SHORT)[monthIdx] ?? "";
  if (tok.length === 2) return pad2(monthIdx + 1);
  return String(monthIdx + 1);
}

function formatAmPm(raw: string, lower: string, hour24: number): string | null {
  if (lower === "오전/오후") return hour24 < 12 ? "오전" : "오후";
  if (lower !== "am/pm" && lower !== "a/p") return null;
  const label = lower === "am/pm" ? (hour24 < 12 ? "AM" : "PM") : hour24 < 12 ? "A" : "P";
  return raw === lower ? label.toLowerCase() : label;
}

const DAY_MS = 86_400_000;
/** The first 1900-system serial after December 31, 9999, used as an early bound. */
const END_OF_DATES = 2_958_466;

/** `day` and `weekday` are kept apart from `dt` because the 1900 system has days no calendar has. */
interface SerialDate {
  dt: Date;
  day: number;
  weekday: number;
}

type NamedDate = SerialDate & { names: DateNames | null };

/**
 * Rounds to the smallest part of a second the format shows, so that rounding up carries into
 * seconds, minutes and the date (#2838). Times without seconds are cut off, as they are.
 */
function roundToShownSeconds(serial: number, tokens: readonly DateToken[]): number {
  const codes = tokens.flatMap((t) => (t.kind === "code" ? [t.lower] : []));
  if (!codes.some((code) => code.startsWith("s") || code.startsWith(".0"))) return serial;
  const fraction = codes.find((code) => code.startsWith(".0"));
  const scale = 10 ** (fraction ? Math.min(3, fraction.length - 1) : 0);
  return Math.round(serial * 86_400 * scale) / scale / 86_400;
}

/**
 * Resolves a non-negative serial. The 1900 system counts from the display-only "January 0"
 * (serial 0) and includes February 29, 1900 (serial 60); its weekdays run unbroken through both.
 */
function resolveSerialDate(serial: number, date1904: boolean): SerialDate {
  const totalMs = Math.round(serial * DAY_MS);
  if (date1904) {
    const dt = new Date(Date.UTC(1904, 0, 1) + totalMs);
    return { dt, day: dt.getUTCDate(), weekday: dt.getUTCDay() };
  }
  const days = Math.floor(totalMs / DAY_MS);
  const realDay = days === 0 ? 1 : days >= 60 ? days - 1 : days;
  const dt = new Date(Date.UTC(1900, 0, realDay) + (totalMs - days * DAY_MS));
  const day = days === 0 ? 0 : days === 60 ? 29 : dt.getUTCDate();
  return { dt, day, weekday: (days + 6) % 7 };
}

function formatDayOrAmPm(tok: DateToken & { kind: "code" }, date: NamedDate): string | null {
  const { raw, lower } = tok;
  const { day, weekday, names } = date;
  if (lower.startsWith("d")) {
    if (lower.length >= 4) return (names?.dayLong ?? DAY_LONG)[weekday] ?? "";
    if (lower.length === 3) return (names?.dayShort ?? DAY_SHORT)[weekday] ?? "";
    return lower.length === 2 ? pad2(day) : String(day);
  }
  if (lower === "aaa") return (names?.dayNarrow ?? KO_DAY_SHORT)[weekday] ?? "";
  if (lower === "aaaa") return (names?.dayNarrow ? names.dayLong : KO_DAY_LONG)[weekday] ?? "";
  return formatAmPm(raw, lower, date.dt.getUTCHours());
}

function formatSingleDateToken(
  tok: DateToken & { kind: "code" },
  isMinute: boolean,
  hasAmPm: boolean,
  date: NamedDate,
): string {
  const { raw, lower } = tok;
  const { dt } = date;
  if (lower.startsWith(".0")) {
    const digits = Math.max(1, Math.min(3, lower.length - 1));
    const msStr = String(dt.getUTCMilliseconds()).padStart(3, "0");
    return `.${msStr.slice(0, digits)}`;
  }
  if (lower.startsWith("y")) {
    const year = dt.getUTCFullYear();
    return lower.length <= 2 ? pad2(year % 100) : String(year);
  }
  if (lower.startsWith("m")) {
    return formatMonthOrMinute(lower, isMinute, dt.getUTCMonth(), dt.getUTCMinutes(), date.names);
  }
  if (lower.startsWith("h")) {
    const hour24 = dt.getUTCHours();
    const hour = hasAmPm ? (hour24 % 12 === 0 ? 12 : hour24 % 12) : hour24;
    return lower.length >= 2 ? pad2(hour) : String(hour);
  }
  if (lower.startsWith("s")) {
    return lower.length >= 2 ? pad2(dt.getUTCSeconds()) : String(dt.getUTCSeconds());
  }
  return formatDayOrAmPm(tok, date) ?? raw;
}

function computeElapsedParts(
  absSec: number,
  tokens: DateToken[],
): { wholeSec: number; fracVal: number; fracDigits: number } {
  const fracTok = tokens.find((t) => t.kind === "code" && t.lower.startsWith(".0"));
  if (fracTok?.kind === "code") {
    const fracDigits = Math.max(1, Math.min(3, fracTok.lower.length - 1));
    const scale = 10 ** fracDigits;
    const total = Math.round(absSec * scale);
    return { wholeSec: Math.floor(total / scale), fracVal: total % scale, fracDigits };
  }
  const hasSec = tokens.some(
    (t) => t.kind === "code" && (t.lower.startsWith("s") || t.lower.startsWith("[s")),
  );
  if (hasSec) return { wholeSec: Math.round(absSec), fracVal: 0, fracDigits: 0 };
  const hasMin = tokens.some(
    (t) => t.kind === "code" && (t.lower.startsWith("m") || t.lower.startsWith("[m")),
  );
  if (hasMin) return { wholeSec: Math.round(absSec / 60) * 60, fracVal: 0, fracDigits: 0 };
  return { wholeSec: Math.round(absSec / 3600) * 3600, fracVal: 0, fracDigits: 0 };
}

function formatElapsedToken(
  lower: string,
  wholeSec: number,
  fracVal: number,
  fracDigits: number,
): string {
  if (lower.startsWith(".0")) {
    return `.${String(fracVal).padStart(fracDigits, "0")}`;
  }
  if (/^\[h+\]$/.test(lower)) {
    return String(Math.floor(wholeSec / 3600)).padStart(lower.length - 2, "0");
  }
  if (/^\[m+\]$/.test(lower)) {
    return String(Math.floor(wholeSec / 60)).padStart(lower.length - 2, "0");
  }
  if (/^\[s+\]$/.test(lower)) {
    return String(wholeSec).padStart(lower.length - 2, "0");
  }
  if (lower.startsWith("h")) {
    const val = Math.floor(wholeSec / 3600) % 24;
    return lower.length >= 2 ? pad2(val) : String(val);
  }
  if (lower.startsWith("m")) {
    const val = Math.floor(wholeSec / 60) % 60;
    return lower.length >= 2 ? pad2(val) : String(val);
  }
  if (lower.startsWith("s")) {
    const val = wholeSec % 60;
    return lower.length >= 2 ? pad2(val) : String(val);
  }
  return lower;
}

function formatElapsedTime(serial: number, tokens: DateToken[], format: NumberText): string {
  const { wholeSec, fracVal, fracDigits } = computeElapsedParts(serial * 86_400, tokens);
  return joinNumberParts(
    tokens.map((tok) =>
      tok.kind === "lit"
        ? { literal: tok.text }
        : formatElapsedToken(tok.lower, wholeSec, fracVal, fracDigits),
    ),
    format,
  );
}

/** Parses an OOXML ISO-8601 date cell (`t="d"`) into an Excel serial number (#1458). */
export function parseIsoDateToSerial(rawValue: string, date1904: boolean): number | null {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z)?)?$/i.exec(
      rawValue.trim(),
    );
  if (!m) return null;
  const ms = m[7] ? Number.parseInt(m[7].padEnd(3, "0").slice(0, 3), 10) : 0;
  const utcMs = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4] ?? "0"),
    Number(m[5] ?? "0"),
    Number(m[6] ?? "0"),
    ms,
  );
  if (date1904) return (utcMs - Date.UTC(1904, 0, 1)) / 86_400_000;
  const days = (utcMs - Date.UTC(1900, 0, 1)) / 86_400_000 + 1;
  return days >= 60 ? days + 1 : days;
}

/**
 * Token-driven Excel date/time formatter preserving token order, localized quoted
 * literals, weekday/month names, AM/PM 12-hour clocks, seconds, and elapsed time (#706).
 */
export function formatExcelDate(serial: number, code: string, date1904: boolean): string {
  const magnitude = Math.abs(serial);
  if ((!date1904 && serial < 0) || magnitude >= END_OF_DATES) return "####";
  const sign = serial < 0 ? "-" : "";
  const tokens = tokenizeDateFormat(code);
  const format = numberTextFormatter(hasDbNum1(code));
  if (hasElapsedToken(tokens)) return sign + formatElapsedTime(magnitude, tokens, format);
  const shown = roundToShownSeconds(magnitude, tokens);
  const date = { ...resolveSerialDate(shown, date1904), names: resolveDateNames(code) };
  if (date.dt.getUTCFullYear() > 9999) return "####";
  const korean = /\[\$-(?:0*412|ko-KR)\]/i.test(code);
  const japanese =
    /\[\$-(?:0*411|ja-JP)\]/i.test(code) ||
    tokens.some((t) => t.kind === "code" && t.lower.startsWith("g"));
  for (const tok of tokens) {
    if (tok.kind === "code" && korean && tok.lower === "am/pm") tok.lower = "오전/오후";
  }
  const hasAmPm = tokens.some(
    (t) =>
      t.kind === "code" && (t.lower === "am/pm" || t.lower === "a/p" || t.lower === "오전/오후"),
  );
  const text = joinNumberParts(
    tokens.map((tok, idx) =>
      tok.kind === "lit"
        ? { literal: tok.text }
        : /^[eg]/.test(tok.lower)
          ? eraToken(tok.lower, date.dt, japanese)
          : formatSingleDateToken(tok, isMinuteContext(tokens, idx), hasAmPm, date),
    ),
    format,
  );
  return sign + text;
}

const DATE_FMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57, 58,
]);

export function isDateOrTimeFormat(
  numFmtId: number | undefined,
  stripped: string,
  rawSection: string,
): boolean {
  if (numFmtId !== undefined && DATE_FMT_IDS.has(numFmtId)) return true;
  if (/^[^#0?%a-z]*g{0,3}e{1,4}(?![a-z])/i.test(stripped)) return true;
  if (rawSection.includes("[") && hasElapsedToken(tokenizeDateFormat(rawSection))) return true;
  if (/aaa|오전\/오후/i.test(stripped)) return true;
  const codes = stripped.replace(/\.0+|general/gi, "");
  // `E+` and `E-` make a number scientific; any other `e` is the year of an era (#2898).
  if (/[#0?%]|e[+-]/i.test(codes)) return false;
  return /[ymdhs]/i.test(codes) || /(?<![a-z])g{1,3}[^a-z]*e{1,4}(?![a-z])/i.test(codes);
}
