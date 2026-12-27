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
  | { kind: "paren"; value: "(" | ")" };

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isJsWs(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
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
    return readRefToken(expr, i, tick);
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

class CfExprParser {
  private pos = 0;
  private depth = 0;
  constructor(
    private readonly tokens: readonly CfToken[],
    private readonly sheet: XlsxSheet,
    private readonly targetRow: number,
    private readonly targetCol: number,
    private readonly anchorRow: number,
    private readonly anchorCol: number,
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

  private resolveRef(tok: CfToken & { kind: "ref" }): number | null {
    const r = tok.absRow ? tok.row : tok.row + (this.targetRow - this.anchorRow);
    const c = tok.absCol ? tok.col : tok.col + (this.targetCol - this.anchorCol);
    return getNumericCellValue(lookupSheetCell(this.sheet, `${r}:${c}`));
  }

  private parsePrimary(): number | null {
    const tok = this.tokens[this.pos++];
    if (!tok) return null;
    if (tok.kind === "num") return tok.value;
    if (tok.kind === "ref") return this.resolveRef(tok);
    if (tok.kind === "op" && (tok.value === "-" || tok.value === "+")) {
      const inner = this.parsePrimary();
      return inner === null ? null : tok.value === "-" ? -inner : inner;
    }
    if (tok.kind === "paren" && tok.value === "(") {
      if (++this.depth > 32) return null;
      const inner = this.parseAdd();
      this.depth -= 1;
      const close = this.tokens[this.pos++];
      return close?.kind === "paren" && close.value === ")" ? inner : null;
    }
    return null;
  }
}

function pushCfWarningOnce(sheet: XlsxSheet, msg: string): void {
  if (!sheet.warnings) sheet.warnings = [];
  if (!sheet.warnings.includes(msg)) sheet.warnings.push(msg);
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
  const value = new CfExprParser(tokens, sheet, targetRow, targetCol, anchorRow, anchorCol).parse();
  return { value, truncated: false, steps };
}

/**
 * Safely evaluates numeric `cellIs` threshold formulas (literals, arithmetic `+ - * / ( )`,
 * and relative/absolute cell references including hidden columns) without `parseFloat` prefix traps (#893, #894, #1657).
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
