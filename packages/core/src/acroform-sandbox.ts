import {
  type AcroFormNumberOptions,
  type AcroFormNumberResult,
  MAX_ACROFORM_NUMBER_CHARS,
  parseAcroFormNumber,
  parseAcroFormNumberWithStats,
} from "./acroform-number.js";
import { VellumError } from "./errors.js";

export {
  type AcroFormNumberOptions,
  type AcroFormNumberResult,
  MAX_ACROFORM_NUMBER_CHARS,
  parseAcroFormNumber,
  parseAcroFormNumberWithStats,
};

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

export function toRequiredNumber(
  raw: string | number | undefined,
  fieldName?: string,
  sepStyle?: number,
): number {
  const result = parseAcroFormNumberWithStats(raw, sepStyle);
  if (result.truncated) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Invalid numeric value${fieldName ? ` in field "${fieldName}"` : ""}: value exceeds length limit (${MAX_ACROFORM_NUMBER_CHARS}).`,
    );
  }
  if (Number.isNaN(result.value)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Invalid numeric value${fieldName ? ` in field "${fieldName}"` : ""}: ${String(raw)}`,
    );
  }
  return result.value;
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
