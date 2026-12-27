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

function normalizeWithSepStyle(raw: string, sepStyle: number): string | null {
  const isEuro = sepStyle === 2 || sepStyle === 3;
  if (isEuro) {
    if (raw.includes(".")) {
      return /^[+-]?\d{1,3}(\.\d{3})*(,\d+)?$/.test(raw)
        ? raw.replace(/\./g, "").replace(",", ".")
        : null;
    }
    return raw.replace(",", ".");
  }
  if (raw.includes(",")) {
    return /^[+-]?\d{1,3}(,\d{3})*(\.\d+)?$/.test(raw) ? raw.replace(/,/g, "") : null;
  }
  return raw;
}

function normalizeCommaOnly(raw: string): string | null {
  const commaCount = (raw.match(/,/g) ?? []).length;
  if (commaCount > 1) {
    return /^[+-]?\d{1,3}(,\d{3})+$/.test(raw) ? raw.replace(/,/g, "") : null;
  }
  // Reject ambiguous single-separator 3-digit values like "1,234" without sepStyle (#528),
  // while accepting leading-zero decimals like "0,125" (#649).
  if (/^[+-]?[1-9]\d{0,2},\d{3}$/.test(raw)) return null;
  return /^[+-]?\d+,\d+$/.test(raw) ? raw.replace(",", ".") : null;
}

function normalizeNumericSeparators(raw: string, sepStyle?: number): string | null {
  if (sepStyle !== undefined) {
    return normalizeWithSepStyle(raw, sepStyle);
  }
  const hasComma = raw.includes(",");
  const hasDot = raw.includes(".");
  if (!hasComma && !hasDot) return raw;
  if (hasComma && hasDot) return normalizeMixedSeparators(raw);
  if (hasComma) return normalizeCommaOnly(raw);
  const dotCount = (raw.match(/\./g) ?? []).length;
  if (dotCount > 1) {
    return /^[+-]?\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, "") : null;
  }
  // Reject ambiguous single-separator 3-digit values like "1.234" without sepStyle (#528),
  // while accepting leading-zero decimals like "0.125" (#649).
  if (/^[+-]?[1-9]\d{0,2}\.\d{3}$/.test(raw)) return null;
  return raw;
}

export function isBlankAcroFormValue(raw: string | number | undefined): boolean {
  if (raw === undefined) return true;
  return typeof raw === "string" && raw.trim().length === 0;
}

/**
 * Normalizes IEEE-754 floating-point artifacts (e.g. `0.1 + 0.2` -> `0.3`) and `-0` -> `0`
 * without rounding exact integers or genuinely distinct high-precision decimals (#1215).
 */
export function normalizeAcroFormNumber(value: number): number {
  if (!Number.isFinite(value)) return value;
  if (Object.is(value, -0)) return 0;
  if (Number.isInteger(value)) return value;
  const rounded = Number(value.toPrecision(12));
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(value)) * 16;
  if (Math.abs(rounded - value) <= tolerance) {
    return Object.is(rounded, -0) ? 0 : rounded;
  }
  return value;
}

export function parseAcroFormNumber(raw: string | number | undefined, sepStyle?: number): number {
  if (typeof raw === "number")
    return Number.isFinite(raw) ? (Object.is(raw, -0) ? 0 : raw) : Number.NaN;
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
  const normalized = normalizeNumericSeparators(stripped, sepStyle);
  if (!normalized || !VALID_NUMBER_PATTERN.test(normalized)) return Number.NaN;
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return Number.NaN;
  const signed = negative ? -Math.abs(parsed) : parsed;
  return Object.is(signed, -0) ? 0 : signed;
}

export function toRequiredNumber(
  raw: string | number | undefined,
  fieldName?: string,
  sepStyle?: number,
): number {
  const num = parseAcroFormNumber(raw, sepStyle);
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
  if (
    PROTOTYPE_KEYS.has(name.toLowerCase()) ||
    name.split(".").some((seg) => PROTOTYPE_KEYS.has(seg.toLowerCase()))
  ) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Forbidden identifier in form script: ${name}`);
  }
  return Object.hasOwn(values, name) ? values[name] : undefined;
}

export function parseBoolArg(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === "true";
}

export function parseQuotedString(raw: string | undefined): string {
  const t = (raw ?? "").trim();
  const inner =
    (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))
      ? t.slice(1, -1)
      : t;
  return inner.replace(/\\u([0-9a-fA-F]{4})/g, (_full, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function skipQuotedSpan(str: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < str.length) {
    if (str[i] === "\\") {
      i += 2;
      continue;
    }
    if (str[i] === quote) return i;
    i += 1;
  }
  return str.length - 1;
}

/** Splits call arguments respecting quoted strings, escapes, and nested parens (#546). */
export function splitCallArgs(argsStr: string): string[] {
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedSpan(argsStr, i, ch);
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      args.push(argsStr.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = argsStr.slice(start).trim();
  if (last.length > 0 || args.length > 0) args.push(last);
  return args;
}

export function extractSepStyleFromFormat(format?: string): number | undefined {
  if (!format) return undefined;
  const m = /^AF(?:Number|Percent)_Format\(([\s\S]*)\);?$/.exec(format.trim());
  if (!m?.[1]) return undefined;
  const args = splitCallArgs(m[1]);
  const val = Number(args[1] ?? 0);
  return Number.isInteger(val) && val >= 0 && val <= 3 ? val : undefined;
}

export function assertSafeScript(script: string): string {
  const trimmed = script.trim();
  const codeOnly = stripQuotedStrings(trimmed);
  if (FORBIDDEN_SYNTAX.test(codeOnly)) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unsafe syntax rejected by AcroForm sandbox.");
  }
  const tokens = codeOnly.match(/[\p{L}_$][\p{L}\p{M}\p{N}_$]*/gu) ?? [];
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
