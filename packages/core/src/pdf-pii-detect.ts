/** User-facing notice that automated PII detection cannot guarantee complete recall (#820). */
export const PII_DETECTION_DISCLAIMER = {
  ko: "자동 개인정보 탐지는 모든 개인정보를 찾지 못할 수 있으므로 최종 공유 전 반드시 직접 검토하세요.",
  en: "Automated PII detection cannot guarantee finding all sensitive data; review the document manually before sharing.",
} as const;

export type PiiCategory = "kr-rrn" | "credit-card" | "email" | "phone" | "ssn" | "custom";

export interface PiiCustomPattern {
  label: string;
  pattern: RegExp;
}

export interface PiiDetectionOptions {
  categories?: readonly PiiCategory[];
  customPatterns?: readonly PiiCustomPattern[];
}

export interface PiiDetectionMatch {
  pageIndex: number;
  category: PiiCategory;
  label?: string;
  value: string;
  maskedPreview: string;
  startOffset: number;
  endOffset: number;
}

const DEFAULT_PII_CATEGORIES: readonly PiiCategory[] = [
  "kr-rrn",
  "credit-card",
  "email",
  "phone",
  "ssn",
];

// Bound separator whitespace and RFC/ITU lengths to guarantee linear-time matching (#1325).
const KR_RRN_RE =
  /(?<!\d)(\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:\s{0,2}-\s{0,2}|\s{1,2})?([1-8]\d{6})(?!\d)/g;
const CARD_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}\b/g;
// Allow space-separated adjacent digits (e.g. `010-1234-5678 3층`) while rejecting hyphen/dot extensions (#1421).
const P_SEP_OPT = "(?:\\s{0,2}[-.]\\s{0,2}|\\s{0,2})";
const P_SEP_REQ = "(?:\\s{0,2}[-.]\\s{0,2}|\\s{1,2})";
const KR_PHONE_RE = new RegExp(
  [
    "(?<!\\d)(?<!\\d[.-])(?<!\\d\\s{1,2}-\\s{0,2})(?:",
    `\\+82[- .]?0?1[016789]${P_SEP_OPT}\\d{3,4}${P_SEP_OPT}\\d{4}`,
    `|\\+82[- .]?0?\\d{1,2}${P_SEP_REQ}\\d{3,4}${P_SEP_REQ}\\d{4}`,
    `|01[016789]${P_SEP_OPT}\\d{3,4}${P_SEP_OPT}\\d{4}`,
    `|050\\d${P_SEP_OPT}\\d{3,4}${P_SEP_OPT}\\d{4}`,
    `|1[568]\\d{2}${P_SEP_REQ}\\d{4}`,
    `|(?:\\+\\d{1,3}[- .]?)?\\(?\\d{2,4}\\)${P_SEP_OPT}\\d{3,4}${P_SEP_OPT}\\d{4}`,
    `|(?:\\+\\d{1,3}[- .]|0\\d{1,2}${P_SEP_REQ})\\d{3,4}${P_SEP_REQ}\\d{4}`,
    ")(?!\\d)(?![.-]\\d)(?!\\s{0,2}-\\s{0,2}\\d)",
  ].join(""),
  "g",
);
const SSN_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;

/** 1:1 char-length normalization of hyphen variants and fullwidth digits (#957). */
const normalizePiiScanText = (t: string): string =>
  t
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-")
    .replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

function maskKrRrn(value: string): string {
  let seen = 0;
  let out = "";
  for (const ch of value) {
    if ((ch >= "0" && ch <= "9") || (ch >= "\uFF10" && ch <= "\uFF19")) {
      out += ++seen <= 7 ? ch : "*";
    } else if (seen <= 7) out += ch;
  }
  return out;
}

function isValidKrRrnDate(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 13) return false;
  const yy = Number.parseInt(digits.slice(0, 2), 10);
  const mm = Number.parseInt(digits.slice(2, 4), 10);
  const dd = Number.parseInt(digits.slice(4, 6), 10);
  const g = digits.charCodeAt(6) - 48;
  if (g < 1 || g > 8 || mm < 1 || mm > 12 || dd < 1) return false;
  const century = g === 1 || g === 2 || g === 5 || g === 6 ? 1900 : 2000;
  const maxDay = new Date(Date.UTC(century + yy, mm, 0)).getUTCDate();
  return dd <= maxDay;
}

function passesLuhn(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function maskEmail(value: string): string {
  const at = value.indexOf("@");
  return at <= 0 ? "***" : `${value[0]}***${value.slice(at)}`;
}

function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length < 4
    ? "****"
    : `${"*".repeat(Math.max(3, digits.length - 4))}${digits.slice(-4)}`;
}

function maskCard(value: string): string {
  return `****-****-****-${value.replace(/\D/g, "").slice(-4)}`;
}

function maskValue(category: PiiCategory, value: string): string {
  if (category === "kr-rrn") return maskKrRrn(value);
  if (category === "credit-card") return maskCard(value);
  if (category === "email") return maskEmail(value);
  if (category === "phone") return maskPhone(value);
  if (category === "ssn") return `***-**-${value.slice(-4)}`;
  return value.length <= 2 ? "**" : `${value[0]}${"*".repeat(value.length - 2)}${value.slice(-1)}`;
}

function isValidCardCandidate(candidate: string): boolean {
  // Reject mixed `-` and ` ` separators so adjacent hyphenated phone/SSN spans cannot form fake cards.
  return !(candidate.includes("-") && candidate.includes(" ")) && passesLuhn(candidate);
}

/** Trims trailing space-separated tokens (e.g. expiry `12/25`) so valid card spans pass Luhn (#1421). */
function resolveLuhnCardMatch(candidate: string): string | null {
  if (isValidCardCandidate(candidate)) return candidate;
  let end = candidate.lastIndexOf(" ");
  while (end >= 13) {
    const trimmed = candidate.slice(0, end);
    if (isValidCardCandidate(trimmed)) return trimmed;
    end = trimmed.lastIndexOf(" ");
  }
  return null;
}

function collectCardMatches(
  pageIndex: number,
  text: string,
  scanText: string,
): PiiDetectionMatch[] {
  const re = new RegExp(CARD_RE.source, CARD_RE.flags);
  const out: PiiDetectionMatch[] = [];
  let match = re.exec(scanText);
  while (match !== null) {
    const normalizedVal = match[0];
    const resolved = resolveLuhnCardMatch(normalizedVal);
    if (resolved !== null) {
      const value = text.slice(match.index, match.index + resolved.length);
      out.push({
        pageIndex,
        category: "credit-card",
        value,
        maskedPreview: maskCard(value),
        startOffset: match.index,
        endOffset: match.index + value.length,
      });
      if (resolved.length < normalizedVal.length) re.lastIndex = match.index + resolved.length;
    } else {
      const firstSpace = normalizedVal.indexOf(" ");
      if (firstSpace !== -1) re.lastIndex = match.index + firstSpace + 1;
    }
    match = re.exec(scanText);
  }
  return out;
}

function collectRegexMatches(
  pageIndex: number,
  text: string,
  scanText: string,
  category: PiiCategory,
  pattern: RegExp,
  options?: { label?: string; validate?: (v: string) => boolean },
): PiiDetectionMatch[] {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const out: PiiDetectionMatch[] = [];
  let match = re.exec(scanText);
  while (match !== null) {
    const normalizedVal = match[0];
    if (normalizedVal.length === 0) {
      re.lastIndex += 1;
      match = re.exec(scanText);
      continue;
    }
    if (!options?.validate || options.validate(normalizedVal)) {
      const value = text.slice(match.index, match.index + normalizedVal.length);
      out.push({
        pageIndex,
        category,
        ...(options?.label ? { label: options.label } : {}),
        value,
        maskedPreview: maskValue(category, value),
        startOffset: match.index,
        endOffset: match.index + value.length,
      });
    }
    match = re.exec(scanText);
  }
  return out;
}

/** Merges sorted non-overlapping incoming matches into sorted accepted matches in O(n + m) (#1325). */
function mergeNonOverlapping(
  accepted: PiiDetectionMatch[],
  incoming: readonly PiiDetectionMatch[],
): PiiDetectionMatch[] {
  if (incoming.length === 0) return accepted;
  if (accepted.length === 0) return [...incoming];
  const merged: PiiDetectionMatch[] = [];
  let a = 0;
  let lastEnd = -1;
  for (const candidate of incoming) {
    while (a < accepted.length && accepted[a].startOffset <= candidate.startOffset) {
      const existing = accepted[a++];
      merged.push(existing);
      lastEnd = existing.endOffset;
    }
    const nextStart = a < accepted.length ? accepted[a].startOffset : Number.POSITIVE_INFINITY;
    if (candidate.startOffset >= lastEnd && candidate.endOffset <= nextStart) {
      merged.push(candidate);
      lastEnd = candidate.endOffset;
    }
  }
  for (; a < accepted.length; a++) merged.push(accepted[a]);
  return merged;
}

/**
 * Detects sensitive PII spans across extracted page text using built-in regional rules
 * (Korean RRN, Luhn-checked cards, emails, phone numbers, US SSN) and optional custom patterns.
 */
export function detectPiiInPages(
  pages: readonly { pageIndex: number; text: string }[],
  options: PiiDetectionOptions = {},
): PiiDetectionMatch[] {
  const active = new Set<PiiCategory>(options.categories ?? DEFAULT_PII_CATEGORIES);
  const matches: PiiDetectionMatch[] = [];

  for (const page of pages) {
    const scanText = normalizePiiScanText(page.text);
    let found: PiiDetectionMatch[] = [];
    const merge = (items: PiiDetectionMatch[]): void => {
      found = mergeNonOverlapping(found, items);
    };
    if (active.has("kr-rrn")) {
      merge(
        collectRegexMatches(page.pageIndex, page.text, scanText, "kr-rrn", KR_RRN_RE, {
          validate: isValidKrRrnDate,
        }),
      );
    }
    if (active.has("credit-card")) merge(collectCardMatches(page.pageIndex, page.text, scanText));
    if (active.has("ssn"))
      merge(collectRegexMatches(page.pageIndex, page.text, scanText, "ssn", SSN_RE));
    if (active.has("email"))
      merge(collectRegexMatches(page.pageIndex, page.text, scanText, "email", EMAIL_RE));
    if (active.has("phone"))
      merge(collectRegexMatches(page.pageIndex, page.text, scanText, "phone", KR_PHONE_RE));
    for (const custom of options.customPatterns ?? []) {
      merge(
        collectRegexMatches(page.pageIndex, page.text, scanText, "custom", custom.pattern, {
          label: custom.label,
        }),
      );
    }
    matches.push(...found);
  }
  return matches;
}
