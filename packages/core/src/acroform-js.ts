import {
  type AcroFormArithmeticOptions,
  collectArithmeticIdentifiers,
  evaluateSafeArithmetic,
  MAX_FORM_EXPR_LENGTH,
} from "./acroform-arithmetic.js";
import {
  assertSafeScript,
  extractSepStyleFromFormat,
  getOwnValue,
  isBlankAcroFormValue,
  normalizeAcroFormNumber,
  parseAcroFormNumber,
  parseBoolArg,
  parseQuotedString,
  splitCallArgs,
  toRequiredNumber,
} from "./acroform-sandbox.js";
import { VellumError } from "./errors.js";

export { evaluateSafeArithmetic };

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

export type AcroFormScriptOptions = AcroFormArithmeticOptions;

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
  if (op === "SUM")
    return normalizeAcroFormNumber(nums.reduce((a, b) => normalizeAcroFormNumber(a + b), 0));
  if (op === "AVG") {
    return normalizeAcroFormNumber(
      nums.reduce((a, b) => normalizeAcroFormNumber(a + b), 0) / nums.length,
    );
  }
  if (op === "PRD")
    return normalizeAcroFormNumber(nums.reduce((a, b) => normalizeAcroFormNumber(a * b), 1));
  if (op === "MIN") return normalizeAcroFormNumber(Math.min(...nums));
  if (op === "MAX") return normalizeAcroFormNumber(Math.max(...nums));
  throw new VellumError("PAGE_OPERATION_FAILED", `Unsupported AFSimple_Calculate op: ${op}`);
}

function formatWithSeparators(
  num: number,
  decimals: number,
  sepStyle: number,
): { text: string; isZero: boolean } {
  const fixed = Math.abs(num).toFixed(Math.max(0, Math.min(10, Math.trunc(decimals))));
  const isZero = /^0(?:\.0+)?$/.test(fixed);
  const [intPart = "0", fracPart] = fixed.split(".");
  // sepStyle: 0 = 1,234.56 | 1 = 1234.56 | 2 = 1.234,56 | 3 = 1234,56
  const useThousands = sepStyle === 0 || sepStyle === 2;
  const thousandsSep = sepStyle === 2 ? "." : ",";
  const decimalSep = sepStyle === 2 || sepStyle === 3 ? "," : ".";
  const grouped = useThousands ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep) : intPart;
  return { text: fracPart !== undefined ? `${grouped}${decimalSep}${fracPart}` : grouped, isZero };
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
  if (isBlankAcroFormValue(value)) return "";
  const num = normalizeAcroFormNumber(toRequiredNumber(value, undefined, sepStyle));
  const { text: body, isZero } = formatWithSeparators(num, nDec, sepStyle);
  const withCurr = strCurrency
    ? bCurrencyPrepend
      ? `${strCurrency}${body}`
      : `${body}${strCurrency}`
    : body;
  if (num < 0 && !isZero) {
    if (negStyle === 2 || negStyle === 3) return `(${withCurr})`;
    return `-${withCurr}`;
  }
  return withCurr;
}

/** Formats a fractional ratio (e.g. `0.25` -> `"25.00%"`) per `AFPercent_Format`. */
export function afPercentFormat(value: string | number, nDec = 2, sepStyle = 0): string {
  if (isBlankAcroFormValue(value)) return "";
  const num = normalizeAcroFormNumber(toRequiredNumber(value, undefined, sepStyle) * 100);
  const { text: formatted, isZero } = formatWithSeparators(num, nDec, sepStyle);
  return `${num < 0 && !isZero ? "-" : ""}${formatted}%`;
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
  if (isBlankAcroFormValue(value)) return { valid: true };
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

function extractSimpleCalcFields(args: readonly string[]): string[] {
  return args.slice(1).flatMap((raw) => {
    const isQuoted =
      (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"));
    return isQuoted
      ? parseQuotedString(raw)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [...raw.matchAll(/["']([^"']+)["']/g)].map((m) => m[1] ?? "");
  });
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
  return afSimpleCalculate(op, extractSimpleCalcFields(args), values, options);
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
    if (
      err instanceof VellumError &&
      (err.details?.reason === "division_by_zero" ||
        err.details?.reason === "max_nesting_depth" ||
        err.details?.reason === "max_length")
    ) {
      return { kind: "calculate", value: Number.NaN, valid: false, message: err.message };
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
  if (script.length > MAX_FORM_EXPR_LENGTH) {
    return {
      kind: "calculate",
      value: Number.NaN,
      valid: false,
      message: `AcroForm script exceeds max length (${MAX_FORM_EXPR_LENGTH}).`,
    };
  }
  const safe = assertSafeScript(script.replace(/;\s*$/, ""));

  const calc = safe.match(/^AFSimple_Calculate\(([\s\S]*)\)$/);
  if (calc?.[1] !== undefined) {
    return { kind: "calculate", value: parseSimpleCalcCall(calc[1], values, options), valid: true };
  }

  const numFmt = safe.match(/^AFNumber_Format\(([\s\S]*)\)$/);
  if (numFmt?.[1] !== undefined) {
    const args = splitCallArgs(numFmt[1]);
    const formatted = afNumberFormat(
      targetValue ?? "",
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
      value: afPercentFormat(targetValue ?? "", Number(args[0] ?? 2), Number(args[1] ?? 0)),
      valid: true,
    };
  }
  const rngVal = safe.match(/^AFRange_Validate\(([\s\S]*)\)$/);
  if (rngVal?.[1] !== undefined) {
    const a = splitCallArgs(rngVal[1]);
    const res = afRangeValidate(
      targetValue ?? "",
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

function findFailedCalcDependency(
  script: string,
  failedFields: ReadonlySet<string>,
): string | null {
  if (failedFields.size === 0 || script.length > MAX_FORM_EXPR_LENGTH) return null;
  let safe: string;
  try {
    safe = assertSafeScript(script.replace(/;\s*$/, ""));
  } catch {
    return null;
  }
  const calc = safe.match(/^AFSimple_Calculate\(([\s\S]*)\)$/);
  if (calc?.[1] !== undefined) {
    const deps = extractSimpleCalcFields(splitCallArgs(calc[1]));
    return deps.find((dep) => failedFields.has(dep)) ?? null;
  }
  try {
    const deps = collectArithmeticIdentifiers(safe);
    return deps.find((dep) => failedFields.has(dep)) ?? null;
  } catch {
    return null;
  }
}

function markCalculationFailed(
  fieldName: string,
  message: string,
  values: Record<string, string | number>,
  formatted: Record<string, string>,
  errors: Record<string, string>,
  failedFields: Set<string>,
): void {
  errors[fieldName] = message;
  failedFields.add(fieldName);
  delete values[fieldName];
  delete formatted[fieldName];
}

function evaluateCalculationStep(
  field: AcroFormFieldRule,
  values: Record<string, string | number>,
  formatted: Record<string, string>,
  errors: Record<string, string>,
  failedFields: Set<string>,
  opts: AcroFormScriptOptions | undefined,
): boolean {
  if (!field.calculate) return true;
  const failedDep = findFailedCalcDependency(field.calculate, failedFields);
  if (failedDep !== null) {
    markCalculationFailed(
      field.name,
      `Calculation depends on failed field "${failedDep}".`,
      values,
      formatted,
      errors,
      failedFields,
    );
    return false;
  }
  try {
    const res = executeAcroFormScript(field.calculate, values, values[field.name], opts);
    if (!res.valid) {
      markCalculationFailed(
        field.name,
        res.message ?? "Calculation failed.",
        values,
        formatted,
        errors,
        failedFields,
      );
      return false;
    }
    if (typeof res.value === "number") values[field.name] = normalizeAcroFormNumber(res.value);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    markCalculationFailed(field.name, msg, values, formatted, errors, failedFields);
    return false;
  }
}

function evaluateSingleField(
  field: AcroFormFieldRule,
  values: Record<string, string | number>,
  formatted: Record<string, string>,
  errors: Record<string, string>,
  failedFields: Set<string>,
): void {
  const sepStyle = extractSepStyleFromFormat(field.format);
  const opts = sepStyle !== undefined ? { sepStyle } : undefined;
  if (!evaluateCalculationStep(field, values, formatted, errors, failedFields, opts)) {
    return;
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
  const failedFields = new Set<string>();

  for (const field of fields) {
    try {
      evaluateSingleField(field, values, formatted, errors, failedFields);
    } catch (err) {
      errors[field.name] = err instanceof Error ? err.message : String(err);
    }
  }

  return { values, formatted, errors };
}
