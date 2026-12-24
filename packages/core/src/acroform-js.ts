import { VellumError } from "./errors.js";

export type AfSimpleOp = "SUM" | "AVG" | "PRD" | "MIN" | "MAX";

export interface AcroFormFieldRule {
  name: string;
  calculate?: string;
  format?: string;
  validate?: string;
}

export interface AcroFormValidationResult {
  valid: boolean;
  message?: string;
}

export interface AcroFormScriptResult {
  kind: "calculate" | "format" | "validate";
  value: number | string | boolean;
  valid: boolean;
  message?: string;
}

export interface FormEvaluationResult {
  values: Record<string, string | number>;
  formatted: Record<string, string>;
  errors: Record<string, string>;
}

const FORBIDDEN_IDENTIFIERS = new Set([
  "constructor",
  "__proto__",
  "prototype",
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

function toFiniteNumber(raw: string | number | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw !== "string") return 0;
  const cleaned = raw.replaceAll(",", "").replace(/[^0-9.+-eE]/g, "");
  if (!cleaned) return 0;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getOwnValue(
  values: Readonly<Record<string, string | number>>,
  name: string,
): string | number | undefined {
  if (FORBIDDEN_IDENTIFIERS.has(name.toLowerCase())) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Forbidden identifier in form script: ${name}`);
  }
  return Object.hasOwn(values, name) ? values[name] : undefined;
}

function assertSafeScript(script: string): string {
  const trimmed = script.trim();
  if (FORBIDDEN_SYNTAX.test(trimmed)) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unsafe syntax rejected by AcroForm sandbox.");
  }
  const tokens = trimmed.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? [];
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

/** Evaluates Acrobat's `AFSimple_Calculate` (`SUM`, `AVG`, `PRD`, `MIN`, `MAX`). */
export function afSimpleCalculate(
  op: AfSimpleOp,
  fieldNames: readonly string[],
  values: Readonly<Record<string, string | number>>,
): number {
  const nums = fieldNames.map((name) => toFiniteNumber(getOwnValue(values, name)));
  if (nums.length === 0) return 0;
  if (op === "SUM") return nums.reduce((a, b) => a + b, 0);
  if (op === "AVG") return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (op === "PRD") return nums.reduce((a, b) => a * b, 1);
  if (op === "MIN") return Math.min(...nums);
  if (op === "MAX") return Math.max(...nums);
  throw new VellumError("PAGE_OPERATION_FAILED", `Unsupported AFSimple_Calculate op: ${op}`);
}

function formatWithSeparators(num: number, decimals: number, sepStyle: number): string {
  const fixed = Math.abs(num).toFixed(Math.max(0, Math.min(10, Math.trunc(decimals))));
  const [intPart = "0", fracPart] = fixed.split(".");
  // sepStyle: 0 = 1,234.56 | 1 = 1234.56 | 2 = 1.234,56 | 3 = 1234,56
  const useThousands = sepStyle === 0 || sepStyle === 2;
  const thousandsSep = sepStyle === 2 ? "." : ",";
  const decimalSep = sepStyle === 2 || sepStyle === 3 ? "," : ".";
  const grouped = useThousands ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep) : intPart;
  return fracPart !== undefined ? `${grouped}${decimalSep}${fracPart}` : grouped;
}

/** Formats a numeric value using Acrobat `AFNumber_Format` semantics. */
export function afNumberFormat(
  value: string | number,
  nDec = 2,
  sepStyle = 0,
  negStyle = 0,
  _currStyle = 0,
  strCurrency = "",
  bCurrencyPrepend = true,
): string {
  const num = toFiniteNumber(value);
  const body = formatWithSeparators(num, nDec, sepStyle);
  const withCurr = strCurrency
    ? bCurrencyPrepend
      ? `${strCurrency}${body}`
      : `${body}${strCurrency}`
    : body;
  if (num < 0) {
    if (negStyle === 2 || negStyle === 3) return `(${withCurr})`;
    return `-${withCurr}`;
  }
  return withCurr;
}

/** Formats a fractional ratio (e.g. `0.25` -> `"25.00%"`) per `AFPercent_Format`. */
export function afPercentFormat(value: string | number, nDec = 2, sepStyle = 0): string {
  const num = toFiniteNumber(value) * 100;
  const formatted = formatWithSeparators(num, nDec, sepStyle);
  return `${num < 0 ? "-" : ""}${formatted}%`;
}

/** Validates a numeric value against bounds per Acrobat `AFRange_Validate`. */
export function afRangeValidate(
  value: string | number,
  bGreaterThan: boolean,
  nGreaterThan: number,
  bLessThan: boolean,
  nLessThan: number,
): AcroFormValidationResult {
  const num = toFiniteNumber(value);
  if (bGreaterThan && num < nGreaterThan) {
    return { valid: false, message: `Value must be >= ${nGreaterThan}.` };
  }
  if (bLessThan && num > nLessThan) {
    return { valid: false, message: `Value must be <= ${nLessThan}.` };
  }
  return { valid: true };
}

type Token =
  | { kind: "num"; value: number }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: "+" | "-" | "*" | "/" | "%" }
  | { kind: "paren"; value: "(" | ")" };

function readNextArithmeticToken(expr: string, i: number): [Token, number] {
  const ch = expr[i] ?? "";
  if (/[0-9.]/.test(ch)) {
    const m = expr.slice(i).match(/^(?:\d+\.?\d*|\.\d+)/);
    if (!m?.[0]) throw new VellumError("PAGE_OPERATION_FAILED", "Invalid number literal.");
    return [{ kind: "num", value: Number.parseFloat(m[0]) }, i + m[0].length];
  }
  if (/[A-Za-z_]/.test(ch)) {
    const m = expr.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (!m?.[0]) throw new VellumError("PAGE_OPERATION_FAILED", "Invalid field identifier.");
    return [{ kind: "ident", value: m[0] }, i + m[0].length];
  }
  if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%") {
    return [{ kind: "op", value: ch }, i + 1];
  }
  if (ch === "(" || ch === ")") {
    return [{ kind: "paren", value: ch }, i + 1];
  }
  throw new VellumError("PAGE_OPERATION_FAILED", `Unexpected token in expression: ${ch}`);
}

function tokenizeArithmetic(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    if (/\s/.test(expr[i] ?? "")) {
      i += 1;
      continue;
    }
    const [tok, next] = readNextArithmeticToken(expr, i);
    tokens.push(tok);
    i = next;
  }
  return tokens;
}

function applyMulOp(op: string | number | undefined, left: number, right: number): number {
  if (op === "*") return left * right;
  if (right === 0) return 0;
  return op === "/" ? left / right : left % right;
}

/** Evaluates a safe arithmetic expression referencing field values without `eval`. */
export function evaluateSafeArithmetic(
  expression: string,
  values: Readonly<Record<string, string | number>>,
): number {
  const safe = assertSafeScript(expression);
  const tokens = tokenizeArithmetic(safe);
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpr = (): number => {
    let left = parseTerm();
    while (peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume()?.value;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    while (
      peek()?.kind === "op" &&
      (peek()?.value === "*" || peek()?.value === "/" || peek()?.value === "%")
    ) {
      const op = consume()?.value;
      left = applyMulOp(op, left, parseUnary());
    }
    return left;
  };

  const parseUnary = (): number => {
    if (peek()?.kind === "op" && peek()?.value === "-") {
      consume();
      return -parseUnary();
    }
    if (peek()?.kind === "op" && peek()?.value === "+") {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = consume();
    if (!tok) throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected end of expression.");
    if (tok.kind === "num") return tok.value;
    if (tok.kind === "ident") return toFiniteNumber(getOwnValue(values, tok.value));
    if (tok.kind === "paren" && tok.value === "(") {
      const inner = parseExpr();
      const close = consume();
      if (close?.kind !== "paren" || close.value !== ")") {
        throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed parenthesis in expression.");
      }
      return inner;
    }
    throw new VellumError("PAGE_OPERATION_FAILED", "Invalid expression operand.");
  };

  const result = parseExpr();
  if (pos < tokens.length) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Trailing tokens in expression.");
  }
  return Number.isFinite(result) ? result : 0;
}

function parseBoolArg(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === "true";
}

function parseQuotedString(raw: string | undefined): string {
  const t = (raw ?? "").trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function parseSimpleCalcCall(
  argsStr: string,
  values: Readonly<Record<string, string | number>>,
): number {
  const match = argsStr.match(/^\s*["'](SUM|AVG|PRD|MIN|MAX)["']\s*,\s*([\s\S]+)$/);
  if (!match?.[1] || !match[2]) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Invalid AFSimple_Calculate arguments.");
  }
  const fields = [...match[2].matchAll(/["']([^"']+)["']/g)].map((m) => m[1] ?? "");
  return afSimpleCalculate(match[1] as AfSimpleOp, fields, values);
}

/**
 * Executes a single safe AcroForm script (`AFSimple_Calculate`, `AFNumber_Format`,
 * `AFPercent_Format`, `AFRange_Validate`, or an arithmetic formula) without `eval`.
 */
export function executeAcroFormScript(
  script: string,
  values: Readonly<Record<string, string | number>>,
  targetValue?: string | number,
): AcroFormScriptResult {
  const safe = assertSafeScript(script.replace(/;\s*$/, ""));

  const calc = safe.match(/^AFSimple_Calculate\(([\s\S]*)\)$/);
  if (calc?.[1] !== undefined) {
    const num = parseSimpleCalcCall(calc[1], values);
    return { kind: "calculate", value: num, valid: true };
  }

  const numFmt = safe.match(/^AFNumber_Format\(([^)]*)\)$/);
  if (numFmt?.[1] !== undefined) {
    const args = numFmt[1].split(",").map((s) => s.trim());
    const formatted = afNumberFormat(
      targetValue ?? 0,
      Number(args[0] ?? 2),
      Number(args[1] ?? 0),
      Number(args[2] ?? 0),
      Number(args[3] ?? 0),
      parseQuotedString(args[4]),
      args[5] === undefined ? true : parseBoolArg(args[5]),
    );
    return { kind: "format", value: formatted, valid: true };
  }

  const pctFmt = safe.match(/^AFPercent_Format\(([^)]*)\)$/);
  if (pctFmt?.[1] !== undefined) {
    const args = pctFmt[1].split(",").map((s) => s.trim());
    const formatted = afPercentFormat(targetValue ?? 0, Number(args[0] ?? 2), Number(args[1] ?? 0));
    return { kind: "format", value: formatted, valid: true };
  }

  const rngVal = safe.match(/^AFRange_Validate\(([^)]*)\)$/);
  if (rngVal?.[1] !== undefined) {
    const args = rngVal[1].split(",").map((s) => s.trim());
    const res = afRangeValidate(
      targetValue ?? 0,
      parseBoolArg(args[0]),
      Number(args[1] ?? 0),
      parseBoolArg(args[2]),
      Number(args[3] ?? 0),
    );
    return { kind: "validate", value: res.valid, valid: res.valid, message: res.message };
  }

  const num = evaluateSafeArithmetic(safe, values);
  return { kind: "calculate", value: num, valid: true };
}

/** Evaluates calculation, validation, and formatting rules across an ordered field list. */
export function evaluateFormCalculations(
  fields: readonly AcroFormFieldRule[],
  initialValues: Readonly<Record<string, string | number>>,
): FormEvaluationResult {
  const values: Record<string, string | number> = { ...initialValues };
  const formatted: Record<string, string> = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    if (field.calculate) {
      const res = executeAcroFormScript(field.calculate, values, values[field.name]);
      if (typeof res.value === "number") values[field.name] = res.value;
    }
    if (field.validate) {
      const res = executeAcroFormScript(field.validate, values, values[field.name]);
      if (!res.valid && res.message) errors[field.name] = res.message;
    }
    if (field.format) {
      const res = executeAcroFormScript(field.format, values, values[field.name]);
      formatted[field.name] = String(res.value);
    } else if (Object.hasOwn(values, field.name)) {
      formatted[field.name] = String(values[field.name]);
    }
  }

  return { values, formatted, errors };
}
