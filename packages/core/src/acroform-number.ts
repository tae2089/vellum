/** Maximum string length accepted by `parseAcroFormNumber` (#1657). */
export const MAX_ACROFORM_NUMBER_CHARS = 128;

export interface AcroFormNumberOptions {
  maxChars?: number;
  onStep?: () => void;
}

export interface AcroFormNumberResult {
  value: number;
  truncated: boolean;
  steps: number;
}

const CURRENCY_CODES = new Set(["USD", "EUR", "KRW", "JPY", "GBP", "CNY", "AUD", "CAD", "CHF"]);

function isWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isSign(code: number): boolean {
  return code === 43 || code === 45;
}

function isCurrencySymbol(code: number): boolean {
  return (
    code === 36 ||
    code === 0xa3 ||
    code === 0xa5 ||
    code === 0x20ac ||
    code === 0x20a9 ||
    code === 0xc6d0
  );
}

function isNumberWhitespace(code: number): boolean {
  if (code === 32 || (code >= 9 && code <= 13)) return true;
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function readDigits(raw: string, start: number, tick: () => void): { end: number; count: number } {
  let i = start;
  while (i < raw.length && isDigit(raw.charCodeAt(i))) {
    tick();
    i += 1;
  }
  return { end: i, count: i - start };
}

function matchCurrencyCode(text: string, pos: number): boolean {
  if (pos + 3 > text.length) return false;
  if (pos > 0 && isWordChar(text.charCodeAt(pos - 1))) return false;
  if (pos + 3 < text.length && isWordChar(text.charCodeAt(pos + 3))) return false;
  return CURRENCY_CODES.has(text.slice(pos, pos + 3).toUpperCase());
}

function stripCurrencyLinear(text: string, tick: () => void): string | null {
  let number = "";
  let numberStarted = false;
  let suffixStarted = false;
  for (let i = 0; i < text.length; i++) {
    tick();
    const code = text.charCodeAt(i);
    if (isNumberWhitespace(code)) continue;
    const currencyLength = isCurrencySymbol(code) ? 1 : matchCurrencyCode(text, i) ? 3 : 0;
    if (currencyLength > 0) {
      suffixStarted = numberStarted;
      i += currencyLength - 1;
      continue;
    }
    // The leading sign can appear on either side of a currency prefix.
    if (suffixStarted) return null;
    if (number !== "" || !isSign(code)) numberStarted = true;
    number += text[i];
  }
  return number;
}

function consumeSign(raw: string, tick: () => void): { next: number; prefix: string } {
  if (raw.length > 0 && isSign(raw.charCodeAt(0))) {
    tick();
    return { next: 1, prefix: raw[0] ?? "" };
  }
  return { next: 0, prefix: "" };
}

function normalizeGroupedNumber(
  raw: string,
  groupSep: number,
  decSep: number | null,
  requireGroup: boolean,
  requireDec: boolean,
  tick: () => void,
): string | null {
  const sign = consumeSign(raw, tick);
  const lead = readDigits(raw, sign.next, tick);
  if (lead.count < 1 || lead.count > 3) return null;
  let out = `${sign.prefix}${raw.slice(sign.next, lead.end)}`;
  let i = lead.end;
  let groups = 0;
  while (i < raw.length && raw.charCodeAt(i) === groupSep) {
    tick();
    const grp = readDigits(raw, i + 1, tick);
    if (grp.count !== 3) return null;
    out += raw.slice(i + 1, grp.end);
    i = grp.end;
    groups += 1;
  }
  if (requireGroup && groups === 0) return null;
  let hasDec = false;
  if (decSep !== null && i < raw.length && raw.charCodeAt(i) === decSep) {
    tick();
    const frac = readDigits(raw, i + 1, tick);
    if (frac.count === 0) return null;
    out += `.${raw.slice(i + 1, frac.end)}`;
    i = frac.end;
    hasDec = true;
  }
  return requireDec && !hasDec ? null : i === raw.length ? out : null;
}

function isAmbiguousThreeDigit(raw: string, sep: number): boolean {
  const start = raw.length > 0 && isSign(raw.charCodeAt(0)) ? 1 : 0;
  const first = raw.charCodeAt(start);
  if (first < 49 || first > 57) return false;
  const noop = () => {};
  const intPart = readDigits(raw, start, noop);
  if (intPart.count < 1 || intPart.count > 3 || raw.charCodeAt(intPart.end) !== sep) return false;
  const fracPart = readDigits(raw, intPart.end + 1, noop);
  return fracPart.count === 3 && fracPart.end === raw.length;
}

function normalizeSingleCommaDecimal(raw: string, tick: () => void): string | null {
  const start = consumeSign(raw, tick).next;
  const intPart = readDigits(raw, start, tick);
  if (intPart.count === 0 || raw.charCodeAt(intPart.end) !== 44) return null;
  tick();
  const fracPart = readDigits(raw, intPart.end + 1, tick);
  if (fracPart.count === 0 || fracPart.end !== raw.length) return null;
  return `${raw.slice(0, intPart.end)}.${raw.slice(intPart.end + 1)}`;
}

interface SeparatorStats {
  dotCount: number;
  commaCount: number;
  lastDot: number;
  lastComma: number;
}

function countSeparators(raw: string, tick: () => void): SeparatorStats {
  let dotCount = 0;
  let commaCount = 0;
  let lastDot = -1;
  let lastComma = -1;
  for (let i = 0; i < raw.length; i++) {
    tick();
    const code = raw.charCodeAt(i);
    if (code === 46) {
      dotCount += 1;
      lastDot = i;
    } else if (code === 44) {
      commaCount += 1;
      lastComma = i;
    }
  }
  return { dotCount, commaCount, lastDot, lastComma };
}

function normalizeWithSepStyle(
  raw: string,
  sepStyle: number,
  stats: SeparatorStats,
  tick: () => void,
): string | null {
  if (sepStyle === 2 || sepStyle === 3) {
    if (stats.dotCount > 0) return normalizeGroupedNumber(raw, 46, 44, false, false, tick);
    return stats.commaCount === 1
      ? `${raw.slice(0, stats.lastComma)}.${raw.slice(stats.lastComma + 1)}`
      : raw;
  }
  return stats.commaCount > 0 ? normalizeGroupedNumber(raw, 44, 46, false, false, tick) : raw;
}

function normalizeSeparatorsLinear(
  raw: string,
  sepStyle: number | undefined,
  tick: () => void,
): string | null {
  const stats = countSeparators(raw, tick);
  if (sepStyle !== undefined) return normalizeWithSepStyle(raw, sepStyle, stats, tick);
  if (stats.commaCount === 0 && stats.dotCount === 0) return raw;
  if (stats.commaCount > 0 && stats.dotCount > 0) {
    const isEuro = stats.lastComma > stats.lastDot;
    return normalizeGroupedNumber(raw, isEuro ? 46 : 44, isEuro ? 44 : 46, false, true, tick);
  }
  if (stats.commaCount > 0) {
    if (stats.commaCount > 1) return normalizeGroupedNumber(raw, 44, null, true, false, tick);
    return isAmbiguousThreeDigit(raw, 44) ? null : normalizeSingleCommaDecimal(raw, tick);
  }
  if (stats.dotCount > 1) return normalizeGroupedNumber(raw, 46, null, true, false, tick);
  return isAmbiguousThreeDigit(raw, 46) ? null : raw;
}

function consumeExponent(text: string, start: number, tick: () => void): number {
  let i = start;
  const code = text.charCodeAt(i);
  if (code !== 101 && code !== 69) return i;
  tick();
  i += 1;
  if (i < text.length && isSign(text.charCodeAt(i))) {
    tick();
    i += 1;
  }
  const exp = readDigits(text, i, tick);
  return exp.count > 0 ? exp.end : -1;
}

/** Validates `^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$` in strict O(n) time. */
function isValidNumberSyntax(text: string, tick: () => void): boolean {
  const start = consumeSign(text, tick).next;
  const intPart = readDigits(text, start, tick);
  let i = intPart.end;
  let fracCount = 0;
  if (i < text.length && text.charCodeAt(i) === 46) {
    tick();
    const frac = readDigits(text, i + 1, tick);
    fracCount = frac.count;
    i = frac.end;
  }
  if (intPart.count === 0 && fracCount === 0) return false;
  return consumeExponent(text, i, tick) === text.length;
}

/**
 * Parses an AcroForm numeric string in strict linear O(n) time with length cap
 * and deterministic step counting (#464, #528, #649, #1657).
 */
export function parseAcroFormNumberWithStats(
  raw: string | number | undefined,
  sepStyle?: number,
  options?: AcroFormNumberOptions,
): AcroFormNumberResult {
  if (typeof raw === "number") {
    const value = Number.isFinite(raw) ? (Object.is(raw, -0) ? 0 : raw) : Number.NaN;
    return { value, truncated: false, steps: 0 };
  }
  if (typeof raw !== "string") return { value: 0, truncated: false, steps: 0 };

  const maxChars = options?.maxChars ?? MAX_ACROFORM_NUMBER_CHARS;
  let steps = 0;
  const tick = () => {
    steps += 1;
    options?.onStep?.();
  };

  let text = raw.trim();
  if (!text) return { value: 0, truncated: false, steps };
  if (text.length > maxChars) return { value: Number.NaN, truncated: true, steps };

  let negative = false;
  if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  const stripped = stripCurrencyLinear(text, tick);
  if (!stripped) return { value: Number.NaN, truncated: false, steps };
  const normalized = normalizeSeparatorsLinear(stripped, sepStyle, tick);
  if (!normalized || !isValidNumberSyntax(normalized, tick)) {
    return { value: Number.NaN, truncated: false, steps };
  }
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return { value: Number.NaN, truncated: false, steps };
  const signed = negative ? -Math.abs(parsed) : parsed;
  return { value: Object.is(signed, -0) ? 0 : signed, truncated: false, steps };
}

/** Parses an AcroForm numeric value in strict linear O(n) time with length cap (#1657). */
export function parseAcroFormNumber(
  raw: string | number | undefined,
  sepStyle?: number,
  options?: AcroFormNumberOptions,
): number {
  return parseAcroFormNumberWithStats(raw, sepStyle, options).value;
}
