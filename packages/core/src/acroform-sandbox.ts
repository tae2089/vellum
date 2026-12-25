import { VellumError } from "./errors.js";

export const PROTOTYPE_KEYS = new Set(["constructor", "__proto__", "prototype"]);
export const FORBIDDEN_IDENTIFIERS = new Set([
  ...PROTOTYPE_KEYS,
  "function",
  "eval",
  "window",
  "globalthis",
  "document",
  "process",
  "import",
  "require",
  "fetch",
  "this",
  "self",
]);

const FORBIDDEN_SYNTAX = /[;`{}[\]\\]|=>|\.\./;
const CURRENCY_PATTERN = /[\s$€£¥₩원]+|\b(?:USD|EUR|KRW|JPY|GBP|CNY|AUD|CAD|CHF)\b/gi;
const VALID_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function normalizeMixedSeparators(raw: string): string | null {
  if (raw.lastIndexOf(",") > raw.lastIndexOf(".")) {
    // European format: 1.234,50 (#464)
    return /^[+-]?\d{1,3}(\.\d{3})*,\d+$/.test(raw)
      ? raw.replace(/\./g, "").replace(",", ".")
      : null;
  }
  // US/KR format: 1,234.50
  return /^[+-]?\d{1,3}(,\d{3})*\.\d+$/.test(raw) ? raw.replace(/,/g, "") : null;
}

function normalizeCommaOnly(raw: string): string | null {
  const commaCount = (raw.match(/,/g) ?? []).length;
  if (commaCount > 1) {
    return /^[+-]?\d{1,3}(,\d{3})+$/.test(raw) ? raw.replace(/,/g, "") : null;
  }
  if (/^[+-]?\d{1,3},\d{3}$/.test(raw)) return raw.replace(",", "");
  return /^[+-]?\d+,\d+$/.test(raw) ? raw.replace(",", ".") : null;
}

function normalizeNumericSeparators(raw: string): string | null {
  const hasComma = raw.includes(",");
  const hasDot = raw.includes(".");
  if (!hasComma && !hasDot) return raw;
  if (hasComma && hasDot) return normalizeMixedSeparators(raw);
  if (hasComma) return normalizeCommaOnly(raw);
  const dotCount = (raw.match(/\./g) ?? []).length;
  if (dotCount > 1) {
    return /^[+-]?\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, "") : null;
  }
  return raw;
}

export function parseAcroFormNumber(raw: string | number | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : Number.NaN;
  if (typeof raw !== "string") return 0;
  let text = raw.trim();
  if (!text) return 0;
  let negative = false;
  if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  const stripped = text.replace(CURRENCY_PATTERN, "");
  if (!stripped) return Number.NaN;
  const normalized = normalizeNumericSeparators(stripped);
  if (!normalized || !VALID_NUMBER_PATTERN.test(normalized)) return Number.NaN;
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return Number.NaN;
  return negative ? -Math.abs(parsed) : parsed;
}

export function toRequiredNumber(raw: string | number | undefined, fieldName?: string): number {
  const num = parseAcroFormNumber(raw);
  if (Number.isNaN(num)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Invalid numeric value${fieldName ? ` in field "${fieldName}"` : ""}: ${String(raw)}`,
    );
  }
  return num;
}

export function stripQuotedStrings(script: string): string {
  return script.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
}

export function getOwnValue(
  values: Readonly<Record<string, string | number>>,
  name: string,
): string | number | undefined {
  if (PROTOTYPE_KEYS.has(name.toLowerCase())) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Forbidden identifier in form script: ${name}`);
  }
  return Object.hasOwn(values, name) ? values[name] : undefined;
}

export function assertSafeScript(script: string): string {
  const trimmed = script.trim();
  const codeOnly = stripQuotedStrings(trimmed);
  if (FORBIDDEN_SYNTAX.test(codeOnly)) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unsafe syntax rejected by AcroForm sandbox.");
  }
  const tokens = codeOnly.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? [];
  for (const tok of tokens) {
    if (FORBIDDEN_IDENTIFIERS.has(tok.toLowerCase())) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Forbidden identifier rejected by AcroForm sandbox: ${tok}`,
      );
    }
  }
  return trimmed;
}
