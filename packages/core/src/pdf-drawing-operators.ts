import type { PdfColorWork } from "./pdf-color-work.js";
import { isPdfWhitespace } from "./pdf-object-bounds.js";

export interface DrawingOperator {
  op: string;
  start: number;
  end: number;
  operands: string[];
}

const delimiters = "()<>[]{}/%";

function skipLiteral(text: string, start: number) {
  let i = start + 1;
  let depth = 1;
  while (i < text.length && depth) {
    const ch = text[i++];
    if (ch === "\\") i++;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return i;
}

function tokenEnd(text: string, i: number) {
  const ch = text[i++];
  if (ch === "%") {
    while (i < text.length && text[i] !== "\r" && text[i] !== "\n") i++;
    return i;
  }
  if (ch === "(") return skipLiteral(text, i - 1);
  if (ch === "<" && text[i] !== "<") {
    const end = text.indexOf(">", i);
    return end < 0 ? text.length : end + 1;
  }
  if ((ch === "<" || ch === ">") && text[i] === ch) return i + 1;
  if (ch !== "/" && delimiters.includes(ch)) return i;
  while (i < text.length && !isPdfWhitespace(text.charCodeAt(i)) && !delimiters.includes(text[i]))
    i++;
  return i;
}

function operand(value: string) {
  return (
    value[0] === "/" ||
    value === "true" ||
    value === "false" ||
    value === "null" ||
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)
  );
}

export function numericOperands(args: readonly string[], count: number) {
  if (args.length !== count || args.some((arg) => !arg || arg.length > 64)) return;
  const numbers = args.map(Number);
  if (numbers.every(Number.isFinite)) return numbers;
}

function* tokens(text: string, work: PdfColorWork) {
  let depth = 0;
  for (let i = 0; i < text.length; ) {
    if (isPdfWhitespace(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const at = i;
    i = tokenEnd(text, i);
    work.spend("steps");
    if (text[at] === "%") continue;
    const token = text.slice(at, i);
    if (token === "[" || token === "<<") depth++;
    if (depth > 0) {
      if (token === "]" || token === ">>") depth--;
      if (depth === 0) yield { token: "", at, end: i };
      continue;
    }
    yield { token, at, end: i };
  }
}

/** Scan each page or Form stream forward once. Preserve literal/hex strings,
 * arrays, property dictionaries and comments. Keep at most the six operands
 * used by the drawing operations we inspect, plus an overflow sentinel. */
export function* drawingOperators(text: string, work: PdfColorWork): Generator<DrawingOperator> {
  let operands: string[] = [];
  let start = 0;
  for (const { token, at, end: i } of tokens(text, work)) {
    if (!token || token[0] === "(" || token[0] === "<" || operand(token)) {
      if (!operands.length) start = at;
      if (operands.length < 7) operands.push(token);
      continue;
    }
    // Do not interpret an inline image's binary data as PDF operators.
    if (token === "BI") {
      yield { op: token, start: at, end: text.length, operands: [] };
      return;
    }
    yield { op: token, start: operands.length ? start : at, end: i, operands };
    operands = [];
  }
}
