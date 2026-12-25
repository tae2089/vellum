import { VellumError } from "./errors.js";

export { convertXfaToAcroFormPdf, type XfaToAcroFormResult } from "./xfa-convert.js";

const MAX_EXPR_LENGTH = 4096;
const MAX_NESTING_DEPTH = 64;
const IDENT_START_RE = /[\p{L}_]/u;
const IDENT_CONT_RE = /[\p{L}\p{N}_.]/u;
const ALLOWED_AGGREGATES = new Set(["sum", "avg", "count", "min", "max"]);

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

type TokenKind = "num" | "str" | "ident" | "op" | "lparen" | "rparen" | "comma" | "eof";

interface Token {
  kind: TokenKind;
  value: string;
}

function readWordOrString(src: string, start: number): { token: Token; next: number } {
  const ch = src[start] ?? "";
  if (ch === '"' || ch === "'") {
    let i = start + 1;
    let buf = "";
    while (i < src.length && src[i] !== ch) {
      buf += src[i] ?? "";
      i += 1;
    }
    if (i >= src.length) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unterminated string literal in XFA rule.");
    }
    return { token: { kind: "str", value: buf }, next: i + 1 };
  }
  let i = start;
  while (i < src.length && IDENT_CONT_RE.test(src[i] ?? "")) i += 1;
  return { token: { kind: "ident", value: src.slice(start, i) }, next: i };
}

function readNextToken(src: string, start: number): { token: Token | null; next: number } {
  const ch = src[start] ?? "";
  if (/\s/.test(ch)) return { token: null, next: start + 1 };
  if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[start + 1] ?? ""))) {
    let j = start + 1;
    while (j < src.length && /[0-9.]/.test(src[j] ?? "")) j += 1;
    return { token: { kind: "num", value: src.slice(start, j) }, next: j };
  }
  if (ch === '"' || ch === "'" || IDENT_START_RE.test(ch)) return readWordOrString(src, start);
  const two = src.slice(start, start + 2);
  if (two === "==" || two === "!=" || two === ">=" || two === "<=") {
    return { token: { kind: "op", value: two }, next: start + 2 };
  }
  if (ch === "(") return { token: { kind: "lparen", value: ch }, next: start + 1 };
  if (ch === ")") return { token: { kind: "rparen", value: ch }, next: start + 1 };
  if (ch === ",") return { token: { kind: "comma", value: ch }, next: start + 1 };
  if ("+-*/><".includes(ch)) return { token: { kind: "op", value: ch }, next: start + 1 };
  throw new VellumError("PAGE_OPERATION_FAILED", `Unexpected character "${ch}" in XFA expression.`);
}

function tokenizeExpression(src: string): Token[] {
  if (src.length > MAX_EXPR_LENGTH) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `XFA expression exceeds max length (${MAX_EXPR_LENGTH}).`,
    );
  }
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const step = readNextToken(src, i);
    if (step.token) tokens.push(step.token);
    i = step.next;
  }
  tokens.push({ kind: "eof", value: "" });
  return tokens;
}

function assertFiniteCalc(val: number, label: string): number {
  if (!Number.isFinite(val))
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Non-finite numeric result (${val}) during XFA calculation (${label}).`,
    );
  return val;
}

function toNumeric(val: string | number | undefined): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val === "string") {
    const parsed = Number.parseFloat(val.replaceAll(",", ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function resolveRefValues(ref: string, state: XfaRuntimeState): number[] {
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
    return table.rows.map((row) => toNumeric(row[colName]));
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
    return matchingTables[0].table.rows.map((row) => toNumeric(row[ref]));
  }
  if (Object.hasOwn(state.values, ref)) return [toNumeric(state.values[ref])];
  throw new VellumError("PAGE_OPERATION_FAILED", `Unknown XFA field reference "${ref}".`);
}

function applyAggregate(fn: string, nums: readonly number[]): number {
  const key = fn.toLowerCase();
  if (key === "count") return nums.length;
  if (nums.length === 0) return 0;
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

function compareValues(op: string, left: number | string, right: number | string): boolean {
  if (op === "==") {
    return typeof left === "string" || typeof right === "string"
      ? String(left) === String(right)
      : left === right;
  }
  if (op === "!=") {
    return typeof left === "string" || typeof right === "string"
      ? String(left) !== String(right)
      : left !== right;
  }
  const ln = toNumeric(left);
  const rn = toNumeric(right);
  if (op === ">") return ln > rn;
  if (op === ">=") return ln >= rn;
  if (op === "<") return ln < rn;
  if (op === "<=") return ln <= rn;
  return false;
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
    const left = this.parseAdd();
    const tok = this.peek();
    let result: number | string | boolean = left;
    if (tok.kind === "op" && ["==", "!=", ">", ">=", "<", "<="].includes(tok.value)) {
      this.next();
      const right = this.parseAdd();
      result = compareValues(tok.value, left, right);
    }
    if (this.peek().kind !== "eof") {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Unexpected trailing token "${this.peek().value}" in XFA expression.`,
      );
    }
    return result;
  }

  private parseAdd(): number | string {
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

  private parseMul(): number | string {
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
      const nums: number[] = [];
      while (this.peek().kind !== "rparen" && this.peek().kind !== "eof") {
        const arg = this.peek();
        if (
          arg.kind === "ident" &&
          (this.tokens[this.pos + 1]?.kind === "comma" ||
            this.tokens[this.pos + 1]?.kind === "rparen")
        ) {
          nums.push(...resolveRefValues(this.next().value, this.state));
        } else {
          nums.push(toNumeric(this.parseAdd()));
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
      return applyAggregate(fnName, nums);
    } finally {
      this.depth -= 1;
    }
  }

  private parsePrimary(): number | string {
    const tok = this.next();
    if (tok.kind === "num") {
      const val = Number.parseFloat(tok.value);
      if (!Number.isFinite(val)) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Invalid number "${tok.value}" in XFA rule.`,
        );
      }
      return val;
    }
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
        const inner = this.parseAdd();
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
