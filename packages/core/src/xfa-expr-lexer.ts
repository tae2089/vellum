import { VellumError } from "./errors.js";

const MAX_EXPR_LENGTH = 4096;
const IDENT_START_RE = /[\p{L}_]/u;
const IDENT_CONT_RE = /[\p{L}\p{N}_.]/u;
export const NUMBER_LITERAL_RE = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

export type TokenKind = "num" | "str" | "ident" | "op" | "lparen" | "rparen" | "comma" | "eof";

export interface Token {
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

function readNumberToken(src: string, start: number): { token: Token; next: number } {
  let j = start + 1;
  while (j < src.length && /[0-9.]/.test(src[j] ?? "")) j += 1;
  const raw = src.slice(start, j);
  if (!NUMBER_LITERAL_RE.test(raw)) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Invalid number "${raw}" in XFA rule.`);
  }
  return { token: { kind: "num", value: raw }, next: j };
}

function readNextToken(src: string, start: number): { token: Token | null; next: number } {
  const ch = src[start] ?? "";
  if (/\s/.test(ch)) return { token: null, next: start + 1 };
  if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[start + 1] ?? ""))) {
    return readNumberToken(src, start);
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

export function tokenizeExpression(src: string): Token[] {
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
