import { parseCellRef } from "./xlsx-parser.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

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

function readCfToken(expr: string, i: number): { token: CfToken | null; next: number } | null {
  const ch = expr[i] ?? "";
  if (/\s/.test(ch)) return { token: null, next: i + 1 };
  const rest = expr.slice(i);
  const refMatch = /^(\$?)([A-Z]{1,3})(\$?)(\d+)/i.exec(rest);
  if (refMatch?.[2] && refMatch[4]) {
    const { row, col } = parseCellRef(`${refMatch[2]}${refMatch[4]}`);
    return {
      token: { kind: "ref", absCol: refMatch[1] === "$", col, absRow: refMatch[3] === "$", row },
      next: i + refMatch[0].length,
    };
  }
  const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(rest);
  if (numMatch?.[0]) {
    const val = Number.parseFloat(numMatch[0]);
    return Number.isFinite(val)
      ? { token: { kind: "num", value: val }, next: i + numMatch[0].length }
      : null;
  }
  if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
    return { token: { kind: "op", value: ch }, next: i + 1 };
  }
  if (ch === "(" || ch === ")") {
    return { token: { kind: "paren", value: ch }, next: i + 1 };
  }
  return null;
}

function tokenizeCfFormula(expr: string): CfToken[] | null {
  const tokens: CfToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const step = readCfToken(expr, i);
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

/**
 * Safely evaluates numeric `cellIs` threshold formulas (literals, arithmetic `+ - * / ( )`,
 * and relative/absolute cell references including hidden columns) without `parseFloat` prefix traps (#893, #894).
 */
export function evaluateCfNumericFormula(
  raw: string,
  sheet: XlsxSheet,
  targetRow: number,
  targetCol: number,
  anchorRow: number,
  anchorCol: number,
): number | null {
  const trimmed = raw.trim().replace(/^=/, "");
  if (!trimmed || trimmed.startsWith('"')) return null;
  const tokens = tokenizeCfFormula(trimmed);
  if (!tokens || tokens.length === 0) return null;
  return new CfExprParser(tokens, sheet, targetRow, targetCol, anchorRow, anchorCol).parse();
}
