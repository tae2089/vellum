import type { FormBuilderFieldType, FormFieldDraft } from "./form-builder.js";
import { appendAcroFormFieldsToPdf } from "./form-pdf-writer.js";
import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { parseXfaXml, type XfaFieldType } from "./xfa-parser.js";
import { extractXfaXmlFromPdf } from "./xfa-writer.js";

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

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
}

export interface XfaToAcroFormResult {
  bytes: Uint8Array;
  convertedCount: number;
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
    return { token: { kind: "str", value: buf }, next: i + 1 };
  }
  let i = start;
  while (i < src.length && /[A-Za-z0-9_.]/.test(src[i] ?? "")) i += 1;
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
  if (ch === '"' || ch === "'" || /[A-Za-z_]/.test(ch)) return readWordOrString(src, start);
  const two = src.slice(start, start + 2);
  if (two === "==" || two === "!=" || two === ">=" || two === "<=") {
    return { token: { kind: "op", value: two }, next: start + 2 };
  }
  if (ch === "(") return { token: { kind: "lparen", value: ch }, next: start + 1 };
  if (ch === ")") return { token: { kind: "rparen", value: ch }, next: start + 1 };
  if (ch === ",") return { token: { kind: "comma", value: ch }, next: start + 1 };
  if ("+-*/><".includes(ch)) return { token: { kind: "op", value: ch }, next: start + 1 };
  return { token: null, next: start + 1 };
}

function tokenizeExpression(src: string): Token[] {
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
    const table = state.tables?.[parts[0]];
    if (table) return table.rows.map((row) => toNumeric(row[parts[1] ?? ""]));
  }
  for (const table of Object.values(state.tables ?? {})) {
    if (table.columns.includes(ref)) {
      return table.rows.map((row) => toNumeric(row[ref]));
    }
  }
  if (ref in state.values) return [toNumeric(state.values[ref])];
  return [];
}

function applyAggregate(fn: string, nums: readonly number[]): number {
  const key = fn.toLowerCase();
  if (key === "count") return nums.length;
  if (nums.length === 0) return 0;
  if (key === "sum") return nums.reduce((a, b) => a + b, 0);
  if (key === "avg") return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (key === "min") return Math.min(...nums);
  if (key === "max") return Math.max(...nums);
  return 0;
}

function compareValues(op: string, left: number | string, right: number | string): boolean {
  if (op === "==")
    return typeof left === "string" || typeof right === "string"
      ? String(left) === String(right)
      : left === right;
  if (op === "!=")
    return typeof left === "string" || typeof right === "string"
      ? String(left) !== String(right)
      : left !== right;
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

  parse(): number | string | boolean {
    const left = this.parseAdd();
    const tok = this.peek();
    if (tok.kind === "op" && ["==", "!=", ">", ">=", "<", "<="].includes(tok.value)) {
      this.next();
      const right = this.parseAdd();
      return compareValues(tok.value, left, right);
    }
    return left;
  }

  private parseAdd(): number | string {
    let left = this.parseMul();
    while (this.peek().kind === "op" && (this.peek().value === "+" || this.peek().value === "-")) {
      const op = this.next().value;
      const right = this.parseMul();
      left = op === "+" ? toNumeric(left) + toNumeric(right) : toNumeric(left) - toNumeric(right);
    }
    return left;
  }

  private parseMul(): number | string {
    let left = this.parsePrimary();
    while (this.peek().kind === "op" && (this.peek().value === "*" || this.peek().value === "/")) {
      const op = this.next().value;
      const right = this.parsePrimary();
      const rNum = toNumeric(right);
      left = op === "*" ? toNumeric(left) * rNum : rNum === 0 ? 0 : toNumeric(left) / rNum;
    }
    return left;
  }

  private parseCall(fnName: string): number {
    this.next(); // consume '('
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
    }
    if (this.peek().kind === "rparen") this.next();
    return applyAggregate(fnName, nums);
  }

  private parsePrimary(): number | string {
    const tok = this.next();
    if (tok.kind === "num") return Number.parseFloat(tok.value);
    if (tok.kind === "str") return tok.value;
    if (tok.kind === "op" && tok.value === "-") return -toNumeric(this.parsePrimary());
    if (tok.kind === "lparen") {
      const inner = this.parseAdd();
      if (this.peek().kind === "rparen") this.next();
      return inner;
    }
    if (tok.kind === "ident") {
      if (this.peek().kind === "lparen") return this.parseCall(tok.value);
      return this.state.values[tok.value] ?? 0;
    }
    return 0;
  }
}

/**
 * Evaluates XFA calculation and conditional visibility rules safely without `eval` or `new Function`.
 * Supports `Sum`, `Avg`, `Count`, `Min`, `Max`, arithmetic operators, and comparison expressions.
 */
export function evaluateXfaRules(
  state: XfaRuntimeState,
  rules: readonly XfaRule[],
): XfaEvaluationResult {
  const values: Record<string, string | number> = { ...state.values };
  const visibility: Record<string, "visible" | "hidden"> = {};
  const working: XfaRuntimeState = { values, tables: state.tables };

  for (const rule of rules) {
    const result = new SafeExprParser(tokenizeExpression(rule.expression), working).parse();
    if (rule.kind === "calculate") {
      values[rule.targetField] = typeof result === "boolean" ? (result ? 1 : 0) : result;
    } else {
      visibility[rule.targetField] = result ? "visible" : "hidden";
    }
  }
  return { values, visibility };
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

function mapXfaType(xfaType: XfaFieldType): FormBuilderFieldType {
  if (xfaType === "checkbox") return "checkbox";
  if (xfaType === "choice") return "select";
  if (xfaType === "signature") return "signature";
  return "text";
}

function stripXfaEntryFromPdf(pdfBytes: Uint8Array): Uint8Array {
  const tail = decodeTrailerTail(pdfBytes);
  const rootObjNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(tail)?.[1] ?? "1", 10);
  const objects = parseIndirectObjects(pdfBytes);
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootObjNum;

  for (const obj of objects) {
    maxId = Math.max(maxId, obj.objectNumber);
    offsets.set(obj.objectNumber, cursor);
    const sp = splitObjectStream(obj.bodyBytes);
    const rawDict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    const rawStream = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    const cleaned = stripBalancedPdfDictEntry(rawDict, "/XFA").text;
    const head = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n${cleaned}`);
    chunks.push(head);
    cursor += head.byteLength;
    if (rawStream !== null) {
      const sHead = encodeRawLatin1("\nstream\n");
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(sHead, rawStream, sTail);
      cursor += sHead.byteLength + rawStream.byteLength + sTail.byteLength;
    } else {
      const end = encodeRawLatin1("\nendobj\n");
      chunks.push(end);
      cursor += end.byteLength;
    }
  }
  const size = maxId + 1;
  const xrefOff = cursor;
  const lines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    lines.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  lines.push(
    `trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  chunks.push(encodeRawLatin1(lines.join("")));
  return concatBytes(chunks);
}

/**
 * Converts an XFA PDF into a standard static AcroForm PDF by stripping `/XFA`
 * and appending standard `/Subtype /Widget` annotations for every detected XFA field.
 */
export function convertXfaToAcroFormPdf(
  pdfBytes: Uint8Array,
  overrides: Record<string, string> = {},
): XfaToAcroFormResult {
  const xml = extractXfaXmlFromPdf(pdfBytes);
  const parsed = xml ? parseXfaXml(xml) : { isXfa: false, fields: [] };
  const stripped = stripXfaEntryFromPdf(pdfBytes);
  if (parsed.fields.length === 0) {
    return { bytes: stripped, convertedCount: 0 };
  }
  const drafts: FormFieldDraft[] = parsed.fields.map((field, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const left = col === 0 ? 0.08 : 0.52;
    const top = Math.min(0.9, 0.14 + row * 0.085);
    return {
      id: `xfa-${idx + 1}`,
      pageIndex: 0,
      type: mapXfaType(field.type),
      name: field.name || `field_${idx + 1}`,
      rect: { left, top, width: 0.38, height: 0.055 },
      defaultValue: overrides[field.name] ?? field.value,
      ...(field.type === "choice" ? { options: [field.value || "Option 1"] } : {}),
    };
  });
  const bytes = appendAcroFormFieldsToPdf(stripped, drafts, [{ width: 612, height: 792 }]);
  return { bytes, convertedCount: drafts.length };
}
