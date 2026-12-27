import {
  applyCfFunction,
  type CfRect,
  type CfStats,
  cfRangeStats,
  emptyCfStats,
  isCfFunction,
  mergeCfStats,
  singleCfStats,
} from "./xlsx-cf-aggregate.js";
import { parseCellRef } from "./xlsx-parser.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

/** Maximum length accepted for XLSX conditional formatting formulas (#1657). */
export const MAX_XLSX_CF_FORMULA_CHARS = 1_024;

/** Privacy-safe warning emitted when XLSX conditional formatting formulas exceed length limits (#1657). */
export const XLSX_CF_FORMULA_TRUNCATED_WARNING =
  "Some conditional formatting formulas were truncated because they exceeded the length limit.";

export interface CfFormulaOptions {
  maxFormulaChars?: number;
  onStep?: () => void;
}

export interface CfFormulaEvalResult {
  value: number | null;
  truncated: boolean;
  steps: number;
}

/** Looks up a cell from visible `cells` or `hiddenCells` for conditional formatting (#894). */
export function lookupSheetCell(sheet: XlsxSheet, key: string): XlsxCell | undefined {
  return sheet.cells.get(key) ?? sheet.hiddenCells?.get(key);
}

export function getNumericCellValue(cell: XlsxCell | undefined): number | null {
  if (cell?.rawType !== "n") return null;
  if (cell.rawNumericValue !== undefined && Number.isFinite(cell.rawNumericValue)) {
    return cell.rawNumericValue;
  }
  const val = Number.parseFloat(cell.value.replace(/[,$₩€£¥%]/g, ""));
  return Number.isFinite(val) ? val : null;
}

type CfToken =
  | { kind: "num"; value: number }
  | { kind: "ref"; absCol: boolean; col: number; absRow: boolean; row: number }
  | { kind: "op"; value: "+" | "-" | "*" | "/" }
  | { kind: "func"; name: string }
  | { kind: "paren"; value: "(" | ")" }
  | { kind: "sep"; value: ":" | "," };

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isJsWs(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

/** Reads a function name; the opening parenthesis after it stays in the input. */
function readFuncToken(
  expr: string,
  start: number,
  tick: () => void,
): { token: CfToken; next: number } | null {
  let pos = start;
  while (isAsciiLetter(expr.charCodeAt(pos))) {
    tick();
    pos += 1;
  }
  const name = expr.slice(start, pos).toUpperCase();
  if (expr[pos] !== "(" || !isCfFunction(name)) return null;
  return { token: { kind: "func", name }, next: pos };
}

function readRefToken(
  expr: string,
  start: number,
  tick: () => void,
): { token: CfToken; next: number } | null {
  const len = expr.length;
  let pos = start;
  const absCol = expr.charCodeAt(pos) === 36;
  if (absCol) pos += 1;
  const colStart = pos;
  while (pos < len && isAsciiLetter(expr.charCodeAt(pos)) && pos - colStart < 3) {
    pos += 1;
  }
  const colLen = pos - colStart;
  if (colLen === 0) return null;
  const absRow = pos < len && expr.charCodeAt(pos) === 36;
  if (absRow) pos += 1;
  const rowStart = pos;
  while (pos < len && isAsciiDigit(expr.charCodeAt(pos))) pos += 1;
  if (pos === rowStart) return null;
  for (let k = start; k < pos; k++) tick();
  const { row, col } = parseCellRef(
    `${expr.slice(colStart, colStart + colLen)}${expr.slice(rowStart, pos)}`,
  );
  return {
    token: { kind: "ref", absCol, col, absRow, row },
    next: pos,
  };
}

function readNumToken(
  expr: string,
  start: number,
  tick: () => void,
): { token: CfToken; next: number } | null {
  const len = expr.length;
  let pos = start;
  let hasDigits = false;
  while (pos < len && isAsciiDigit(expr.charCodeAt(pos))) {
    hasDigits = true;
    tick();
    pos += 1;
  }
  if (pos < len && expr.charCodeAt(pos) === 46) {
    tick();
    pos += 1;
    while (pos < len && isAsciiDigit(expr.charCodeAt(pos))) {
      hasDigits = true;
      tick();
      pos += 1;
    }
  }
  if (!hasDigits || pos === start) return null;
  const val = Number.parseFloat(expr.slice(start, pos));
  return Number.isFinite(val) ? { token: { kind: "num", value: val }, next: pos } : null;
}

function readCfToken(
  expr: string,
  i: number,
  tick: () => void,
): { token: CfToken | null; next: number } | null {
  const code = expr.charCodeAt(i);
  if (isJsWs(code)) {
    tick();
    return { token: null, next: i + 1 };
  }
  if (code === 36 || isAsciiLetter(code)) {
    return readRefToken(expr, i, tick) ?? readFuncToken(expr, i, tick);
  }
  if (isAsciiDigit(code) || code === 46) {
    return readNumToken(expr, i, tick);
  }
  if (code === 43 || code === 45 || code === 42 || code === 47) {
    tick();
    return { token: { kind: "op", value: expr[i] as "+" | "-" | "*" | "/" }, next: i + 1 };
  }
  if (code === 40 || code === 41) {
    tick();
    return { token: { kind: "paren", value: expr[i] as "(" | ")" }, next: i + 1 };
  }
  if (code === 58 || code === 44) {
    tick();
    return { token: { kind: "sep", value: expr[i] as ":" | "," }, next: i + 1 };
  }
  return null;
}

function tokenizeCfFormula(expr: string, tick: () => void): CfToken[] | null {
  const tokens: CfToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const step = readCfToken(expr, i, tick);
    if (!step) return null;
    if (step.token) tokens.push(step.token);
    i = step.next;
  }
  return tokens;
}

/** Where a formula takes its cell values from. */
interface CfCellSource {
  cell(ref: CfToken & { kind: "ref" }): number | null;
  range(from: CfToken & { kind: "ref" }, to: CfToken & { kind: "ref" }): CfStats | null;
}

function sheetCellSource(
  sheet: XlsxSheet,
  targetRow: number,
  targetCol: number,
  anchorRow: number,
  anchorCol: number,
): CfCellSource {
  const row = (ref: CfToken & { kind: "ref" }) =>
    ref.absRow ? ref.row : ref.row + (targetRow - anchorRow);
  const col = (ref: CfToken & { kind: "ref" }) =>
    ref.absCol ? ref.col : ref.col + (targetCol - anchorCol);
  return {
    cell: (ref) => getNumericCellValue(lookupSheetCell(sheet, `${row(ref)}:${col(ref)}`)),
    range: (from, to) => {
      const rect: CfRect = {
        r0: Math.min(row(from), row(to)),
        r1: Math.max(row(from), row(to)),
        c0: Math.min(col(from), col(to)),
        c1: Math.max(col(from), col(to)),
      };
      return cfRangeStats(sheet, rect);
    },
  };
}

/** Gives every reference its own number, so only a formula that cannot be read yields `null`. */
const SYNTAX_PROBE: CfCellSource = {
  cell: (ref) => 1 + ref.row * 0.37 + ref.col * 0.0113,
  range: (from, to) => singleCfStats(2 + from.row * 0.41 + to.row * 0.29 + to.col * 0.0171),
};

class CfExprParser {
  private pos = 0;
  private depth = 0;
  constructor(
    private readonly tokens: readonly CfToken[],
    private readonly source: CfCellSource,
  ) {}

  parse(): number | null {
    const val = this.parseAdd();
    return val !== null && this.pos === this.tokens.length && Number.isFinite(val) ? val : null;
  }

  private parseAdd(): number | null {
    let left = this.parseMul();
    if (left === null) return null;
    while (this.peekOp("+", "-")) {
      const op = (this.tokens[this.pos++] as CfToken & { kind: "op" }).value;
      const right = this.parseMul();
      if (right === null) return null;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  private parseMul(): number | null {
    let left = this.parsePrimary();
    if (left === null) return null;
    while (this.peekOp("*", "/")) {
      const op = (this.tokens[this.pos++] as CfToken & { kind: "op" }).value;
      const right = this.parsePrimary();
      if (right === null || (op === "/" && right === 0)) return null;
      left = op === "*" ? left * right : left / right;
    }
    return left;
  }

  private peekOp(a: string, b: string): boolean {
    const tok = this.tokens[this.pos];
    return tok?.kind === "op" && (tok.value === a || tok.value === b);
  }

  private isSeparator(offset: number, value: ":" | ","): boolean {
    const tok = this.tokens[this.pos + offset];
    return tok?.kind === "sep" && tok.value === value;
  }

  private parseArgument(): CfStats | null {
    const from = this.tokens[this.pos];
    if (from?.kind !== "ref") {
      const value = this.parseAdd();
      return value === null ? null : singleCfStats(value);
    }
    const to = this.isSeparator(1, ":") ? this.tokens[this.pos + 2] : from;
    if (to?.kind !== "ref") return null;
    const end = this.tokens[this.pos + (to === from ? 1 : 3)];
    const isWholeArgument = end?.kind === "sep" || (end?.kind === "paren" && end.value === ")");
    if (isWholeArgument) {
      this.pos += to === from ? 1 : 3;
      return this.source.range(from, to);
    }
    const value = this.parseAdd();
    return value === null ? null : singleCfStats(value);
  }

  private parseCall(name: string): number | null {
    this.pos += 1;
    if (++this.depth > 32) return null;
    const total = emptyCfStats();
    for (;;) {
      const arg = this.parseArgument();
      if (!arg) return null;
      mergeCfStats(total, arg);
      if (!this.isSeparator(0, ",")) break;
      this.pos += 1;
    }
    this.depth -= 1;
    const close = this.tokens[this.pos++];
    return close?.kind === "paren" && close.value === ")" ? applyCfFunction(name, total) : null;
  }

  private parsePrimary(): number | null {
    const tok = this.tokens[this.pos++];
    if (!tok) return null;
    if (tok.kind === "num") return tok.value;
    if (tok.kind === "ref") return this.source.cell(tok);
    if (tok.kind === "func") return this.parseCall(tok.name);
    if (tok.kind === "op" && (tok.value === "-" || tok.value === "+")) {
      const inner = this.parsePrimary();
      return inner === null ? null : tok.value === "-" ? -inner : inner;
    }
    return tok.kind === "paren" && tok.value === "(" ? this.parseGroup() : null;
  }

  private parseGroup(): number | null {
    if (++this.depth > 32) return null;
    const inner = this.parseAdd();
    this.depth -= 1;
    const close = this.tokens[this.pos++];
    return close?.kind === "paren" && close.value === ")" ? inner : null;
  }
}

function pushCfWarningOnce(sheet: XlsxSheet, msg: string): void {
  if (!sheet.warnings) sheet.warnings = [];
  if (!sheet.warnings.includes(msg)) sheet.warnings.push(msg);
}

/** Whether a threshold formula uses only syntax that {@link evaluateCfNumericFormula} can read. */
export function isReadableCfFormula(raw: string): boolean {
  const tokens = tokenizeCfFormula(raw.trim().replace(/^=/, ""), () => {});
  return tokens !== null && new CfExprParser(tokens, SYNTAX_PROBE).parse() !== null;
}

/**
 * Evaluates numeric `cellIs` threshold formulas in strict linear O(n) time with length caps
 * and deterministic step accounting (#893, #894, #1657).
 */
export function evaluateCfNumericFormulaWithStats(
  raw: string,
  sheet: XlsxSheet,
  targetRow: number,
  targetCol: number,
  anchorRow: number,
  anchorCol: number,
  options?: CfFormulaOptions,
): CfFormulaEvalResult {
  const maxChars = options?.maxFormulaChars ?? MAX_XLSX_CF_FORMULA_CHARS;
  let trimmed = raw.trim();
  if (trimmed.startsWith("=")) trimmed = trimmed.slice(1);
  if (!trimmed || trimmed.startsWith('"')) return { value: null, truncated: false, steps: 0 };
  if (trimmed.length > maxChars) {
    pushCfWarningOnce(sheet, XLSX_CF_FORMULA_TRUNCATED_WARNING);
    return { value: null, truncated: true, steps: 0 };
  }
  let steps = 0;
  const tick = () => {
    steps += 1;
    options?.onStep?.();
  };
  const tokens = tokenizeCfFormula(trimmed, tick);
  if (!tokens || tokens.length === 0) return { value: null, truncated: false, steps };
  const value = new CfExprParser(
    tokens,
    sheetCellSource(sheet, targetRow, targetCol, anchorRow, anchorCol),
  ).parse();
  return { value, truncated: false, steps };
}

/**
 * Safely evaluates numeric `cellIs` threshold formulas (literals, arithmetic `+ - * / ( )`,
 * `AVERAGE`/`COUNT`/`MAX`/`MIN`/`SUM`, and relative/absolute cell references including hidden columns) without `parseFloat` prefix traps (#893, #894, #1657).
 */
export function evaluateCfNumericFormula(
  raw: string,
  sheet: XlsxSheet,
  targetRow: number,
  targetCol: number,
  anchorRow: number,
  anchorCol: number,
  options?: CfFormulaOptions,
): number | null {
  return evaluateCfNumericFormulaWithStats(
    raw,
    sheet,
    targetRow,
    targetCol,
    anchorRow,
    anchorCol,
    options,
  ).value;
}
