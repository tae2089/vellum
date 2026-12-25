import {
  assertSafeScript,
  extractSepStyleFromFormat,
  getOwnValue,
  parseAcroFormNumber,
  parseBoolArg,
  parseQuotedString,
  splitCallArgs,
  toRequiredNumber,
} from "./acroform-sandbox.js";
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

export interface AcroFormScriptOptions {
  /** Acrobat separator style (0=1,234.56 | 1=1234.56 | 2=1.234,56 | 3=1234,56) for unambiguous parsing (#528). */
  sepStyle?: number;
}

/** Evaluates Acrobat's `AFSimple_Calculate` (`SUM`, `AVG`, `PRD`, `MIN`, `MAX`). */
export function afSimpleCalculate(
  op: AfSimpleOp,
  fieldNames: readonly string[],
  values: Readonly<Record<string, string | number>>,
  options?: AcroFormScriptOptions,
): number {
  const nums = fieldNames.map((name) =>
    toRequiredNumber(getOwnValue(values, name), name, options?.sepStyle),
  );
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
  const num = toRequiredNumber(value, undefined, sepStyle);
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
  const num = toRequiredNumber(value, undefined, sepStyle) * 100;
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
  options?: AcroFormScriptOptions,
): AcroFormValidationResult {
  const num = parseAcroFormNumber(value, options?.sepStyle);
  if (Number.isNaN(num)) {
    return { valid: false, message: "Value must be a valid number." };
  }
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
  if (right === 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Division by zero in AcroForm expression.");
  }
  return op === "/" ? left / right : left % right;
}

/** Evaluates a safe arithmetic expression referencing field values without `eval`. */
export function evaluateSafeArithmetic(
  expression: string,
  values: Readonly<Record<string, string | number>>,
  options?: AcroFormScriptOptions,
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
    if (tok.kind === "ident") {
      return toRequiredNumber(getOwnValue(values, tok.value), tok.value, options?.sepStyle);
    }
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
  if (!Number.isFinite(result)) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Division by zero in AcroForm expression.");
  }
  return result;
}

function parseSimpleCalcCall(
  argsStr: string,
  values: Readonly<Record<string, string | number>>,
  options?: AcroFormScriptOptions,
): number {
  const args = splitCallArgs(argsStr);
  const op = parseQuotedString(args[0]) as AfSimpleOp;
  if (!["SUM", "AVG", "PRD", "MIN", "MAX"].includes(op) || args.length < 2) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Invalid AFSimple_Calculate arguments.");
  }
  const fields = args.slice(1).flatMap((raw) => {
    const isQuoted =
      (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"));
    return isQuoted
      ? parseQuotedString(raw)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [...raw.matchAll(/["']([^"']+)["']/g)].map((m) => m[1] ?? "");
  });
  return afSimpleCalculate(op, fields, values, options);
}

function runArithmeticScript(
  safe: string,
  values: Readonly<Record<string, string | number>>,
  options?: AcroFormScriptOptions,
): AcroFormScriptResult {
  try {
    return {
      kind: "calculate",
      value: evaluateSafeArithmetic(safe, values, options),
      valid: true,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("Division by zero")) {
      return { kind: "calculate", value: Number.NaN, valid: false, message: msg };
    }
    throw err;
  }
}

/**
 * Executes a single safe AcroForm script (`AFSimple_Calculate`, `AFNumber_Format`,
 * `AFPercent_Format`, `AFRange_Validate`, or an arithmetic formula) without `eval`.
 */
export function executeAcroFormScript(
  script: string,
  values: Readonly<Record<string, string | number>>,
  targetValue?: string | number,
  options?: AcroFormScriptOptions,
): AcroFormScriptResult {
  const safe = assertSafeScript(script.replace(/;\s*$/, ""));

  const calc = safe.match(/^AFSimple_Calculate\(([\s\S]*)\)$/);
  if (calc?.[1] !== undefined) {
    return { kind: "calculate", value: parseSimpleCalcCall(calc[1], values, options), valid: true };
  }

  const numFmt = safe.match(/^AFNumber_Format\(([\s\S]*)\)$/);
  if (numFmt?.[1] !== undefined) {
    const args = splitCallArgs(numFmt[1]);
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

  const pctFmt = safe.match(/^AFPercent_Format\(([\s\S]*)\)$/);
  if (pctFmt?.[1] !== undefined) {
    const args = splitCallArgs(pctFmt[1]);
    return {
      kind: "format",
      value: afPercentFormat(targetValue ?? 0, Number(args[0] ?? 2), Number(args[1] ?? 0)),
      valid: true,
    };
  }
  const rngVal = safe.match(/^AFRange_Validate\(([\s\S]*)\)$/);
  if (rngVal?.[1] !== undefined) {
    const a = splitCallArgs(rngVal[1]);
    const res = afRangeValidate(
      targetValue ?? 0,
      parseBoolArg(a[0]),
      Number(a[1] ?? 0),
      parseBoolArg(a[2]),
      Number(a[3] ?? 0),
      options,
    );
    return { kind: "validate", value: res.valid, valid: res.valid, message: res.message };
  }
  return runArithmeticScript(safe, values, options);
}

function evaluateSingleField(
  field: AcroFormFieldRule,
  values: Record<string, string | number>,
  formatted: Record<string, string>,
  errors: Record<string, string>,
): void {
  const sepStyle = extractSepStyleFromFormat(field.format);
  const opts = sepStyle !== undefined ? { sepStyle } : undefined;
  if (field.calculate) {
    const res = executeAcroFormScript(field.calculate, values, values[field.name], opts);
    if (!res.valid) {
      errors[field.name] = res.message ?? "Calculation failed.";
      return;
    }
    if (typeof res.value === "number") values[field.name] = res.value;
  }
  if (field.validate) {
    const res = executeAcroFormScript(field.validate, values, values[field.name], opts);
    if (!res.valid && res.message) errors[field.name] = res.message;
  }
  if (field.format) {
    formatted[field.name] = String(
      executeAcroFormScript(field.format, values, values[field.name], opts).value,
    );
  } else if (Object.hasOwn(values, field.name)) {
    formatted[field.name] = String(values[field.name]);
  }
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
    try {
      evaluateSingleField(field, values, formatted, errors);
    } catch (err) {
      errors[field.name] = err instanceof Error ? err.message : String(err);
    }
  }

  return { values, formatted, errors };
}
