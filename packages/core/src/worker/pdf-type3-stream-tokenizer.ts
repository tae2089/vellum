import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { zlibInflateSync } from "../pdf-flate-inflate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";

export const MAX_CONTENT_INFLATE_BYTES = 16 * 1024 * 1024;
const UTF8_DEC = new TextDecoder("utf-8", { fatal: false });
const UTF16BE_DEC = new TextDecoder("utf-16be", { fatal: false });
const UTF16LE_DEC = new TextDecoder("utf-16le", { fatal: false });

export type StreamToken =
  | { kind: "number"; raw: string; value: number }
  | { kind: "name"; raw: string }
  | { kind: "literal"; raw: string; bytes: Uint8Array }
  | { kind: "hex"; raw: string; bytes: Uint8Array }
  | { kind: "array"; raw: string; items: StreamToken[] }
  | { kind: "dict"; raw: string }
  | { kind: "inline-image"; raw: string }
  | { kind: "op"; raw: string };

function decodeAsciiHexBytes(data: Uint8Array): Uint8Array | null {
  let hex = "";
  for (let i = 0; i < data.length; i++) {
    const ch = String.fromCharCode(data[i] ?? 0);
    if (ch === ">") break;
    if (/\s/.test(ch)) continue;
    if (!/[0-9A-Fa-f]/.test(ch)) return null;
    hex += ch;
  }
  if (hex.length % 2 === 1) hex += "0";
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function parseStreamFilters(dict: string): string[] {
  const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Filter");
  if (!entry) return [];
  const val = dict.slice(entry.valueStart, entry.valueEnd).trim();
  if (val.startsWith("[")) return val.match(/\/[^\s/<>[\]()%]+/g) ?? [];
  return val.startsWith("/") ? [val] : [];
}

/**
 * Decodes raw content/XObject stream bytes supporting unencoded, `/FlateDecode` (Predictor <= 1),
 * and `/ASCIIHexDecode`. Returns `null` on unsupported filters or failed inflation (fail-closed).
 */
export function decodeContentStreamBytes(rawStream: Uint8Array, dict: string): Uint8Array | null {
  const filters = parseStreamFilters(dict);
  if (filters.length === 0) return rawStream;
  let current = rawStream;
  for (const filter of filters) {
    if (filter === "/ASCIIHexDecode" || filter === "/AHx") {
      const dec = decodeAsciiHexBytes(current);
      if (!dec) return null;
      current = dec;
      continue;
    }
    if (filter === "/FlateDecode" || filter === "/Fl") {
      const pred = /\/Predictor\s+(\d+)/.exec(dict)?.[1];
      if (pred && Number.parseInt(pred, 10) > 1) return null;
      const inf = zlibInflateSync(current, MAX_CONTENT_INFLATE_BYTES);
      if (!inf) return null;
      current = inf;
      continue;
    }
    return null;
  }
  return current;
}

/** Decodes `#XX` escapes in a PDF name token (retaining leading `/`). */
export function decodePdfName(raw: string): string {
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

const SIMPLE_ESCAPES: Readonly<Record<string, number>> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  b: 0x08,
  f: 0x0c,
};

function parseLiteralEscape(text: string, i: number, out: number[]): number | null {
  const next = text[i + 1];
  if (next === undefined) return null;
  const simple = SIMPLE_ESCAPES[next];
  if (simple !== undefined) {
    out.push(simple);
    return i + 2;
  }
  if (next === "\n") return i + 2;
  if (next === "\r") return i + (text[i + 2] === "\n" ? 3 : 2);
  if (next >= "0" && next <= "7") {
    let oct = next;
    let step = 2;
    while (step < 4 && (text[i + step] ?? "") >= "0" && (text[i + step] ?? "") <= "7") {
      oct += text[i + step];
      step += 1;
    }
    out.push(Number.parseInt(oct, 8) & 0xff);
    return i + step;
  }
  out.push(next.charCodeAt(0) & 0xff);
  return i + 2;
}

/** Parses a PDF literal string `(...)` into raw byte values handling nested parens and escapes. */
export function parseLiteralBytes(
  text: string,
  start: number,
): { bytes: Uint8Array; end: number } | null {
  if (text[start] !== "(") return null;
  const out: number[] = [];
  let i = start + 1;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      const nextIdx = parseLiteralEscape(text, i, out);
      if (nextIdx === null) return null;
      i = nextIdx;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")" && --depth === 0) return { bytes: Uint8Array.from(out), end: i + 1 };
    out.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  return null;
}

/** Parses a PDF hex string `<...>` into raw byte values. */
export function parseHexStringBytes(
  text: string,
  start: number,
): { bytes: Uint8Array; end: number } | null {
  if (text[start] !== "<" || text[start + 1] === "<") return null;
  const close = text.indexOf(">", start + 1);
  if (close < 0) return null;
  const compact = text.slice(start + 1, close).replace(/\s+/g, "");
  if (compact.length > 0 && !/^[0-9A-Fa-f]+$/.test(compact)) return null;
  const padded = compact.length % 2 === 1 ? `${compact}0` : compact;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return { bytes: out, end: close + 1 };
}

/** Encodes raw bytes as an uppercase PDF hex string `<...>`. */
export function serializeHexString(bytes: Uint8Array): string {
  let out = "<";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).toUpperCase().padStart(2, "0");
  }
  return `${out}>`;
}

/** Decodes a PDF literal or hex text string (UTF-16BE, UTF-16LE, UTF-8, or Latin-1). */
export function decodePdfTextValue(rawToken: string): string {
  const trimmed = rawToken.trim();
  let bytes: Uint8Array | null = null;
  if (trimmed.startsWith("(")) bytes = parseLiteralBytes(trimmed, 0)?.bytes ?? null;
  else if (trimmed.startsWith("<")) bytes = parseHexStringBytes(trimmed, 0)?.bytes ?? null;
  if (!bytes || bytes.length === 0) return "";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return UTF16BE_DEC.decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return UTF16LE_DEC.decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return UTF8_DEC.decode(bytes.subarray(3));
  }
  return decodeRawLatin1(bytes);
}

function isDelimiter(code: number): boolean {
  return (
    code === 0x28 || // (
    code === 0x29 || // )
    code === 0x3c || // <
    code === 0x3e || // >
    code === 0x5b || // [
    code === 0x5d || // ]
    code === 0x7b || // {
    code === 0x7d || // }
    code === 0x2f || // /
    code === 0x25 // %
  );
}

function isWs(code: number): boolean {
  return (
    code === 0x00 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0c ||
    code === 0x0d ||
    code === 0x20
  );
}

function skipWsAndComments(text: string, pos: number): number {
  let i = pos;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (isWs(c)) {
      i += 1;
      continue;
    }
    if (c === 0x25) {
      while (i < text.length && text.charCodeAt(i) !== 0x0a && text.charCodeAt(i) !== 0x0d) i += 1;
      continue;
    }
    break;
  }
  return i;
}

function readBalancedDictEnd(text: string, start: number): number {
  let i = start + 2;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const c = text[i];
    if (c === "(") {
      const lit = parseLiteralBytes(text, i);
      if (!lit) return -1;
      i = lit.end;
      continue;
    }
    if (c === "<" && text[i + 1] === "<") {
      depth += 1;
      i += 2;
      continue;
    }
    if (c === ">" && text[i + 1] === ">") {
      depth -= 1;
      i += 2;
      continue;
    }
    i += 1;
  }
  return depth === 0 ? i : -1;
}

function skipInlineImageIdData(text: string, idPos: number): number {
  let j = idPos + 3;
  while (j < text.length - 1) {
    const after = j + 3;
    const endOk =
      after >= text.length || isWs(text.charCodeAt(after)) || isDelimiter(text.charCodeAt(after));
    if (isWs(text.charCodeAt(j)) && text[j + 1] === "E" && text[j + 2] === "I" && endOk) {
      return after;
    }
    j += 1;
  }
  return -1;
}

function readInlineImageEnd(text: string, start: number): number {
  let i = skipWsAndComments(text, start + 2);
  while (i < text.length) {
    const c = text[i];
    if (c === "(") {
      const lit = parseLiteralBytes(text, i);
      if (!lit) return -1;
      i = lit.end;
      continue;
    }
    if (c === "I" && text[i + 1] === "D") {
      const prevOk = i === 0 || isWs(text.charCodeAt(i - 1)) || isDelimiter(text.charCodeAt(i - 1));
      const nextCode = text.charCodeAt(i + 2);
      if (prevOk && (isWs(nextCode) || Number.isNaN(nextCode)))
        return skipInlineImageIdData(text, i);
    }
    i += 1;
  }
  return -1;
}

function readAtomEnd(text: string, start: number): number {
  let i = start;
  while (i < text.length && !isWs(text.charCodeAt(i)) && !isDelimiter(text.charCodeAt(i))) {
    i += 1;
  }
  return i;
}

function parseArrayToken(
  text: string,
  start: number,
  depth: number,
): { token: StreamToken; end: number } | null {
  if (depth > 32) return null;
  const items: StreamToken[] = [];
  let i = skipWsAndComments(text, start + 1);
  while (i < text.length && text[i] !== "]") {
    const next = readSingleToken(text, i, depth + 1);
    if (!next) return null;
    items.push(next.token);
    i = skipWsAndComments(text, next.end);
  }
  if (text[i] !== "]") return null;
  return { token: { kind: "array", raw: text.slice(start, i + 1), items }, end: i + 1 };
}

function readSingleToken(
  text: string,
  pos: number,
  depth: number,
): { token: StreamToken; end: number } | null {
  const ch = text[pos];
  if (ch === "(") {
    const lit = parseLiteralBytes(text, pos);
    if (!lit) return null;
    return {
      token: { kind: "literal", raw: text.slice(pos, lit.end), bytes: lit.bytes },
      end: lit.end,
    };
  }
  if (ch === "<") {
    if (text[pos + 1] === "<") {
      const end = readBalancedDictEnd(text, pos);
      if (end < 0) return null;
      return { token: { kind: "dict", raw: text.slice(pos, end) }, end };
    }
    const hex = parseHexStringBytes(text, pos);
    if (!hex) return null;
    return {
      token: { kind: "hex", raw: text.slice(pos, hex.end), bytes: hex.bytes },
      end: hex.end,
    };
  }
  if (ch === "[") return parseArrayToken(text, pos, depth);
  if (ch === "/") {
    const end = readAtomEnd(text, pos + 1);
    return { token: { kind: "name", raw: text.slice(pos, end) }, end };
  }
  const end = readAtomEnd(text, pos);
  if (end <= pos) return null;
  const raw = text.slice(pos, end);
  if (raw === "BI") {
    const imgEnd = readInlineImageEnd(text, pos);
    if (imgEnd < 0) return null;
    return { token: { kind: "inline-image", raw: text.slice(pos, imgEnd) }, end: imgEnd };
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
    return { token: { kind: "number", raw, value: Number(raw) }, end };
  }
  return { token: { kind: "op", raw }, end };
}

/**
 * Losslessly tokenizes a decoded PDF content stream. Returns `null` on malformed syntax,
 * excessive nesting, or ambiguous inline images so callers can fail closed to rasterization.
 */
export function tokenizeContentStream(bytes: Uint8Array): StreamToken[] | null {
  const text = decodeRawLatin1(bytes);
  const tokens: StreamToken[] = [];
  let i = skipWsAndComments(text, 0);
  while (i < text.length) {
    const next = readSingleToken(text, i, 0);
    if (!next) return null;
    tokens.push(next.token);
    i = skipWsAndComments(text, next.end);
  }
  return tokens;
}

export function encodeContentText(text: string): Uint8Array {
  return encodeRawLatin1(text);
}
