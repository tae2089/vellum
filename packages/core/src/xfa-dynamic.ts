import { VellumError } from "./errors.js";
import { NUMBER_LITERAL_RE, type Token, tokenizeExpression } from "./xfa-expr-lexer.js";

export { convertXfaToAcroFormPdf, type XfaToAcroFormResult } from "./xfa-convert.js";

const MAX_NESTING_DEPTH = 64;
const ALLOWED_AGGREGATES = new Set(["sum", "avg", "count", "min", "max"]);
const COMPARISON_OPS = new Set(["==", "!=", ">", ">=", "<", "<="]);
// Runtime values use decimal dots and optional comma-separated groups of three digits.
const NUMERIC_FIELD_RE =
  /^[+-]?(?:(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

export interface XfaRule {
  targetField: string;
  kind: "calculate" | "visible";
  expression: string;
}

export interface XfaRepeatingTable {
  name: string;
  columns: string[];
  rows: Array<Record<string, string | number>>;
}

export interface XfaRuntimeState {
  values: Record<string, string | number>;
  tables?: Record<string, XfaRepeatingTable>;
}

export interface XfaEvaluationResult {
  values: Record<string, string | number>;
  visibility: Record<string, "visible" | "hidden">;
  errors: Record<string, string>;
}

function assertFiniteCalc(val: number, label: string): number {
  if (!Number.isFinite(val))
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Non-finite numeric result (${val}) during XFA calculation (${label}).`,
    );
  return val;
}

type NumericOperand = string | number | boolean | undefined;

function toNumeric(val: NumericOperand): number {
  if (val === undefined) return 0;
  if (typeof val === "boolean") return val ? 1 : 0;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const text = val.trim();
    if (!text) return 0;
    if (NUMERIC_FIELD_RE.test(text)) {
      const number = Number(text.replaceAll(",", ""));
      if (Number.isFinite(number)) return number;
    }
  }
  throw new VellumError("PAGE_OPERATION_FAILED", "Invalid numeric value in XFA calculation.");
}

function columnValues(table: XfaRepeatingTable, column: string): NumericOperand[] {
  return table.rows.map((row) => (Object.hasOwn(row, column) ? row[column] : undefined));
}

function resolveRefValues(ref: string, state: XfaRuntimeState): NumericOperand[] {
  const parts = ref.split(".");
  if (parts.length === 2 && parts[0] && parts[1]) {
    const [tableName, colName] = parts;
    const table =
      state.tables && Object.hasOwn(state.tables, tableName) ? state.tables[tableName] : undefined;
    if (!table) {
      throw new VellumError("PAGE_OPERATION_FAILED", `Unknown XFA table "${tableName}".`);
    }
    const hasCol =
      table.columns.includes(colName) || table.rows.some((row) => Object.hasOwn(row, colName));
    if (!hasCol) {
      throw new VellumError("PAGE_OPERATION_FAILED", `Unknown XFA table column "${ref}".`);
    }
    return columnValues(table, colName);
  }
  // Reject ambiguous unqualified column refs shared by multiple tables regardless of insertion order (#1013).
  const matchingTables: Array<{ name: string; table: XfaRepeatingTable }> = [];
  for (const [name, table] of Object.entries(state.tables ?? {})) {
    if (table.columns.includes(ref)) matchingTables.push({ name, table });
  }
  if (matchingTables.length > 1) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Ambiguous XFA column reference "${ref}" found in multiple tables (${matchingTables.map((t) => t.name).join(", ")}). Use table.${ref}.`,
    );
  }
  if (matchingTables.length === 1 && matchingTables[0]) {
    return columnValues(matchingTables[0].table, ref);
  }
  if (Object.hasOwn(state.values, ref)) return [state.values[ref]];
  throw new VellumError("PAGE_OPERATION_FAILED", `Unknown XFA field reference "${ref}".`);
}

function applyAggregate(fn: string, inputs: readonly NumericOperand[]): number {
  const key = fn.toLowerCase();
  if (key === "count") return inputs.length;
  if (inputs.length === 0) return 0;
  const nums = inputs.map(toNumeric);
  if (key === "sum")
    return assertFiniteCalc(
      nums.reduce((a, b) => a + b, 0),
      "Sum",
    );
  if (key === "avg") return assertFiniteCalc(nums.reduce((a, b) => a + b, 0) / nums.length, "Avg");
  if (key === "min") return assertFiniteCalc(Math.min(...nums), "Min");
  if (key === "max") return assertFiniteCalc(Math.max(...nums), "Max");
  throw new VellumError("PAGE_OPERATION_FAILED", `Unsupported XFA function "${fn}".`);
}

function compareValues(
  op: string,
  left: number | string | boolean,
  right: number | string | boolean,
): boolean {
  if (op === "==") {
    return typeof left === "string" || typeof right === "string"
      ? String(left) === String(right)
      : toNumeric(left) === toNumeric(right);
  }
  if (op === "!=") {
    return typeof left === "string" || typeof right === "string"
      ? String(left) !== String(right)
      : toNumeric(left) !== toNumeric(right);
  }
  const ln = toNumeric(left);
  const rn = toNumeric(right);
  if (op === ">") return ln > rn;
  if (op === ">=") return ln >= rn;
  if (op === "<") return ln < rn;
  if (op === "<=") return ln <= rn;
  return false;
}

function parseNumberLiteral(raw: string): number {
  const val = NUMBER_LITERAL_RE.test(raw) ? Number.parseFloat(raw) : Number.NaN;
  if (!Number.isFinite(val)) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Invalid number "${raw}" in XFA rule.`);
  }
  return val;
}

class SafeExprParser {
  private pos = 0;
  private depth = 0;
  constructor(
    private readonly tokens: readonly Token[],
    private readonly state: XfaRuntimeState,
  ) {}

  private peek(): Token {
    return this.tokens[this.pos] ?? { kind: "eof", value: "" };
  }

  private next(): Token {
    const tok = this.peek();
    this.pos += 1;
    return tok;
  }

  private enterDepth(): void {
    this.depth += 1;
    if (this.depth > MAX_NESTING_DEPTH) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `XFA expression exceeds max nesting depth (${MAX_NESTING_DEPTH}).`,
      );
    }
  }

  parse(): number | string | boolean {
    const result = this.parseComparison();
    if (this.peek().kind !== "eof") {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Unexpected trailing token "${this.peek().value}" in XFA expression.`,
      );
    }
    return result;
  }

  private parseComparison(): number | string | boolean {
    const left = this.parseAdd();
    const tok = this.peek();
    if (tok.kind === "op" && COMPARISON_OPS.has(tok.value)) {
      this.next();
      const right = this.parseAdd();
      return compareValues(tok.value, left, right);
    }
    return left;
  }

  private parseAdd(): number | string | boolean {
    let left = this.parseMul();
    while (this.peek().kind === "op" && (this.peek().value === "+" || this.peek().value === "-")) {
      const op = this.next().value;
      const right = this.parseMul();
      left = assertFiniteCalc(
        op === "+" ? toNumeric(left) + toNumeric(right) : toNumeric(left) - toNumeric(right),
        op,
      );
    }
    return left;
  }

  private parseMul(): number | string | boolean {
    let left = this.parsePrimary();
    while (this.peek().kind === "op" && (this.peek().value === "*" || this.peek().value === "/")) {
      const op = this.next().value;
      const right = this.parsePrimary();
      const rNum = toNumeric(right);
      if (op === "/" && rNum === 0) {
        throw new VellumError("PAGE_OPERATION_FAILED", "Division by zero in XFA expression.");
      }
      left = assertFiniteCalc(op === "*" ? toNumeric(left) * rNum : toNumeric(left) / rNum, op);
    }
    return left;
  }

  private parseCall(fnName: string): number {
    if (!ALLOWED_AGGREGATES.has(fnName.toLowerCase())) {
      throw new VellumError("PAGE_OPERATION_FAILED", `Unsupported XFA function "${fnName}".`);
    }
    this.next(); // consume '('
    this.enterDepth();
    try {
      const inputs: NumericOperand[] = [];
      while (this.peek().kind !== "rparen" && this.peek().kind !== "eof") {
        const arg = this.peek();
        if (
          arg.kind === "ident" &&
          (this.tokens[this.pos + 1]?.kind === "comma" ||
            this.tokens[this.pos + 1]?.kind === "rparen")
        ) {
          inputs.push(...resolveRefValues(this.next().value, this.state));
        } else {
          inputs.push(this.parseAdd());
        }
        if (this.peek().kind === "comma") this.next();
        else if (this.peek().kind !== "rparen") {
          throw new VellumError("PAGE_OPERATION_FAILED", "Missing comma or ')' in XFA call.");
        }
      }
      if (this.peek().kind !== "rparen") {
        throw new VellumError("PAGE_OPERATION_FAILED", `Unclosed call to "${fnName}".`);
      }
      this.next();
      return applyAggregate(fnName, inputs);
    } finally {
      this.depth -= 1;
    }
  }

  private parsePrimary(): number | string | boolean {
    const tok = this.next();
    if (tok.kind === "num") return parseNumberLiteral(tok.value);
    if (tok.kind === "str") return tok.value;
    if (tok.kind === "op" && tok.value === "-") {
      this.enterDepth();
      try {
        return -toNumeric(this.parsePrimary());
      } finally {
        this.depth -= 1;
      }
    }
    if (tok.kind === "lparen") {
      this.enterDepth();
      try {
        const inner = this.parseComparison();
        if (this.peek().kind !== "rparen") {
          throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed '(' in XFA expression.");
        }
        this.next();
        return inner;
      } finally {
        this.depth -= 1;
      }
    }
    if (tok.kind === "ident") {
      if (this.peek().kind === "lparen") return this.parseCall(tok.value);
      if (!Object.hasOwn(this.state.values, tok.value)) {
        throw new VellumError("PAGE_OPERATION_FAILED", `Unknown XFA field "${tok.value}".`);
      }
      return this.state.values[tok.value] ?? 0;
    }
    throw new VellumError("PAGE_OPERATION_FAILED", "Missing operand in XFA expression.");
  }
}

function applyOneXfaRule(
  rule: XfaRule,
  working: XfaRuntimeState,
  values: Record<string, string | number>,
  visibility: Record<string, "visible" | "hidden">,
): void {
  const result = new SafeExprParser(tokenizeExpression(rule.expression), working).parse();
  if (rule.kind === "calculate") {
    if (typeof result === "number") assertFiniteCalc(result, rule.targetField);
    values[rule.targetField] = typeof result === "boolean" ? (result ? 1 : 0) : result;
  } else {
    visibility[rule.targetField] = result ? "visible" : "hidden";
  }
}

/**
 * Evaluates XFA calculation and conditional visibility rules safely without `eval` or `new Function`.
 * Reports per-rule errors without overwriting existing values or halting other rules (#822, #841, #842, #904).
 */
export function evaluateXfaRules(
  state: XfaRuntimeState,
  rules: readonly XfaRule[],
): XfaEvaluationResult {
  const values: Record<string, string | number> = { ...state.values };
  const visibility: Record<string, "visible" | "hidden"> = {};
  const errors: Record<string, string> = {};
  const working: XfaRuntimeState = { values, tables: state.tables };

  for (const rule of rules) {
    try {
      applyOneXfaRule(rule, working, values, visibility);
    } catch (err) {
      errors[rule.targetField] = err instanceof Error ? err.message : String(err);
    }
  }
  return { values, visibility, errors };
}

/** Immutably appends a new row to a dynamic XFA repeating subform/table. */
export function addXfaRepeatingRow(
  table: XfaRepeatingTable,
  initialRow: Record<string, string | number> = {},
): XfaRepeatingTable {
  const row: Record<string, string | number> = {};
  for (const col of table.columns) row[col] = initialRow[col] ?? "";
  for (const [k, v] of Object.entries(initialRow)) row[k] = v;
  return { ...table, columns: [...table.columns], rows: [...table.rows, row] };
}

/** Immutably removes a row at `rowIndex` from a dynamic XFA repeating subform/table. */
export function removeXfaRepeatingRow(
  table: XfaRepeatingTable,
  rowIndex: number,
): XfaRepeatingTable {
  if (rowIndex < 0 || rowIndex >= table.rows.length) {
    return { ...table, columns: [...table.columns], rows: [...table.rows] };
  }
  return {
    ...table,
    columns: [...table.columns],
    rows: table.rows.filter((_, idx) => idx !== rowIndex),
  };
}
