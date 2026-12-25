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
  const ampm = /^(?:AM\/PM|am\/pm|A\/P|a\/p)/.exec(slice);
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
  if (/[ymdhsa]/i.test(ch)) {
    const lc = ch.toLowerCase();
    let j = i + 1;
    while (j < section.length && (section[j] ?? "").toLowerCase() === lc) j += 1;
    const raw = section.slice(i, j);
    return { token: { kind: "code", raw, lower: raw.toLowerCase() }, next: j };
  }
  return { token: { kind: "lit", text: ch }, next: i + 1 };
}

function tokenizeDateFormat(section: string): DateToken[] {
  const tokens: DateToken[] = [];
  let i = 0;
  while (i < section.length) {
    const ch = section[i] ?? "";
    if (ch === "[") {
      const end = section.indexOf("]", i + 1);
      if (end >= 0) {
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
): string {
  if (isMinute) return tok.length >= 2 ? pad2(min) : String(min);
  if (tok.length >= 4) return MONTH_LONG[monthIdx] ?? "";
  if (tok.length === 3) return MONTH_SHORT[monthIdx] ?? "";
  if (tok.length === 2) return pad2(monthIdx + 1);
  return String(monthIdx + 1);
}

function formatAmPm(raw: string, lower: string, hour24: number): string | null {
  if (lower !== "am/pm" && lower !== "a/p") return null;
  const label = lower === "am/pm" ? (hour24 < 12 ? "AM" : "PM") : hour24 < 12 ? "A" : "P";
  return raw === lower ? label.toLowerCase() : label;
}

function formatDayOrAmPm(tok: DateToken & { kind: "code" }, dt: Date): string | null {
  const { raw, lower } = tok;
  if (lower.startsWith("d")) {
    if (lower.length >= 4) return DAY_LONG[dt.getUTCDay()] ?? "";
    if (lower.length === 3) return DAY_SHORT[dt.getUTCDay()] ?? "";
    return lower.length === 2 ? pad2(dt.getUTCDate()) : String(dt.getUTCDate());
  }
  if (lower === "aaa") return KO_DAY_SHORT[dt.getUTCDay()] ?? "";
  if (lower === "aaaa") return KO_DAY_LONG[dt.getUTCDay()] ?? "";
  return formatAmPm(raw, lower, dt.getUTCHours());
}

function formatSingleDateToken(
  tok: DateToken & { kind: "code" },
  isMinute: boolean,
  hasAmPm: boolean,
  dt: Date,
): string {
  const { raw, lower } = tok;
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
    return formatMonthOrMinute(lower, isMinute, dt.getUTCMonth(), dt.getUTCMinutes());
  }
  if (lower.startsWith("h")) {
    const hour24 = dt.getUTCHours();
    const hour = hasAmPm ? (hour24 % 12 === 0 ? 12 : hour24 % 12) : hour24;
    return lower.length >= 2 ? pad2(hour) : String(hour);
  }
  if (lower.startsWith("s")) {
    return lower.length >= 2 ? pad2(dt.getUTCSeconds()) : String(dt.getUTCSeconds());
  }
  return formatDayOrAmPm(tok, dt) ?? raw;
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
    return `${sign}${Math.floor(totalSec / 60)}:${pad2(secs)}`;
  }
  return `${sign}${totalSec}`;
}

/**
 * Token-driven Excel date/time formatter preserving token order, localized quoted
 * literals, weekday/month names, AM/PM 12-hour clocks, seconds, and elapsed time (#706).
 */
export function formatExcelDate(serial: number, code: string, date1904: boolean): string {
  const lowerBracket = code.toLowerCase();
  if (/\[h+\]|\[m+\]|\[s+\]/.test(lowerBracket)) {
    return formatElapsedTime(serial, lowerBracket);
  }
  const epochMs = date1904
    ? Date.UTC(1904, 0, 1) + Math.round(serial * 86_400_000)
    : Date.UTC(1900, 0, 1) + Math.round(((serial >= 60 ? serial - 1 : serial) - 1) * 86_400_000);
  const dt = new Date(epochMs);
  const tokens = tokenizeDateFormat(code);
  const hasAmPm = tokens.some(
    (t) => t.kind === "code" && (t.lower === "am/pm" || t.lower === "a/p"),
  );
  return tokens
    .map((tok, idx) =>
      tok.kind === "lit"
        ? tok.text
        : formatSingleDateToken(tok, isMinuteContext(tokens, idx), hasAmPm, dt),
    )
    .join("");
}
