import {
  assertSafeScript,
  getOwnValue,
  normalizeAcroFormNumber,
  toRequiredNumber,
} from "./acroform-sandbox.js";
import { VellumError } from "./errors.js";

export const MAX_FORM_EXPR_LENGTH = 4096;
export const MAX_FORM_EXPR_DEPTH = 64;

export interface AcroFormArithmeticOptions {
  /** Acrobat separator style (0=1,234.56 | 1=1234.56 | 2=1.234,56 | 3=1234,56) for unambiguous parsing (#528). */
  sepStyle?: number;
}

type Token =
  | { kind: "num"; value: number }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: "+" | "-" | "*" | "/" | "%" }
  | { kind: "paren"; value: "(" | ")" };

const UNICODE_IDENT_START = /[\p{L}_]/u;
const UNICODE_DOTTED_IDENT = /^[\p{L}_][\p{L}\p{M}\p{N}_]*(?:\.[\p{L}\p{M}\p{N}_]+)*/u;

function readNextArithmeticToken(expr: string, i: number): [Token, number] {
  const ch = expr[i] ?? "";
  if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(expr[i + 1] ?? ""))) {
    const m = expr.slice(i).match(/^(?:\d+\.?\d*|\.\d+)/);
    if (!m?.[0]) throw new VellumError("PAGE_OPERATION_FAILED", "Invalid number literal.");
    return [{ kind: "num", value: Number.parseFloat(m[0]) }, i + m[0].length];
  }
  if (UNICODE_IDENT_START.test(ch)) {
    const m = expr.slice(i).match(UNICODE_DOTTED_IDENT);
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

/** Extracts referenced field identifiers from a safe arithmetic expression (#1215). */
export function collectArithmeticIdentifiers(expression: string): string[] {
  if (expression.length > MAX_FORM_EXPR_LENGTH) return [];
  const tokens = tokenizeArithmetic(assertSafeScript(expression));
  return tokens
    .filter((t): t is Extract<Token, { kind: "ident" }> => t.kind === "ident")
    .map((t) => t.value);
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
  if (op === "*") return normalizeAcroFormNumber(left * right);
  if (right === 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Division by zero in AcroForm expression.", {
      details: { reason: "division_by_zero" },
    });
  }
  return normalizeAcroFormNumber(op === "/" ? left / right : left % right);
}

/**
 * Evaluates a safe arithmetic expression referencing field values without `eval`,
 * enforcing length and parenthesis/unary nesting depth caps (#904).
 */
export function evaluateSafeArithmetic(
  expression: string,
  values: Readonly<Record<string, string | number>>,
  options?: AcroFormArithmeticOptions,
): number {
  if (expression.length > MAX_FORM_EXPR_LENGTH) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `AcroForm expression exceeds max length (${MAX_FORM_EXPR_LENGTH}).`,
      { details: { reason: "max_length" } },
    );
  }
  const safe = assertSafeScript(expression);
  const tokens = tokenizeArithmetic(safe);
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const enterDepth = () => {
    depth += 1;
    if (depth > MAX_FORM_EXPR_DEPTH) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `AcroForm expression exceeds max nesting depth (${MAX_FORM_EXPR_DEPTH}).`,
        { details: { reason: "max_nesting_depth" } },
      );
    }
  };

  const parseExpr = (): number => {
    let left = parseTerm();
    while (peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume()?.value;
      left = normalizeAcroFormNumber(op === "+" ? left + parseTerm() : left - parseTerm());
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
    const ch = peek();
    if (ch?.kind === "op" && (ch.value === "-" || ch.value === "+")) {
      consume();
      enterDepth();
      try {
        return ch.value === "-" ? -parseUnary() : parseUnary();
      } finally {
        depth -= 1;
      }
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
      enterDepth();
      try {
        const inner = parseExpr();
        const close = consume();
        if (close?.kind !== "paren" || close.value !== ")") {
          throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed parenthesis in expression.");
        }
        return inner;
      } finally {
        depth -= 1;
      }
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
  return normalizeAcroFormNumber(result);
}
