import { decodeTiffLzw } from "./adapters/tiff-lzw.js";
import {
  getPdfDictArrayInner,
  getPdfDictInt,
  getPdfDictName,
  getPdfDictSubdict,
} from "./pdf-dict-read.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { zlibInflateSync } from "./pdf-flate-inflate.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

const MAX_DECODE_INFLATE_BYTES = 16 * 1024 * 1024;
const PDF_ESC_BYTES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };

export interface DecodedPdfString {
  ok: boolean;
  value: string;
  reason?: string;
}

export interface ParsedTokenSpan {
  end: number;
  kind: "literal" | "hex" | "ref";
  raw: string;
  refObjNum?: number;
}

function decodeUtf16Bytes(bytes: Uint8Array, bigEndian: boolean): DecodedPdfString {
  if (bytes.length % 2 !== 0) {
    return { ok: false, value: "", reason: bigEndian ? "truncated-utf16be" : "truncated-utf16le" };
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 2) {
    const hi = bigEndian ? (bytes[i] ?? 0) : (bytes[i + 1] ?? 0);
    const lo = bigEndian ? (bytes[i + 1] ?? 0) : (bytes[i] ?? 0);
    out += String.fromCharCode((hi << 8) | lo);
  }
  return { ok: true, value: out };
}

function decodeByteArrayToText(bytes: Uint8Array): DecodedPdfString {
  const b0 = bytes[0];
  const b1 = bytes[1];
  if (bytes.length >= 2 && b0 === 0xfe && b1 === 0xff) {
    return decodeUtf16Bytes(bytes.subarray(2), true);
  }
  if (bytes.length >= 2 && b0 === 0xff && b1 === 0xfe) {
    return decodeUtf16Bytes(bytes.subarray(2), false);
  }
  if (bytes.length >= 3 && b0 === 0xef && b1 === 0xbb && bytes[2] === 0xbf) {
    try {
      return {
        ok: true,
        value: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(3)),
      };
    } catch {
      return { ok: false, value: "", reason: "invalid-utf8" };
    }
  }
  return { ok: true, value: decodeRawLatin1(bytes) };
}

function consumeLiteralEscape(
  inner: string,
  slashIdx: number,
): { byte: number | null; nextIndex: number } {
  const next = inner[slashIdx + 1] ?? "";
  if (next === "\r") {
    return { byte: null, nextIndex: slashIdx + (inner[slashIdx + 2] === "\n" ? 2 : 1) };
  }
  if (next === "\n") {
    return { byte: null, nextIndex: slashIdx + 1 };
  }
  if (/[0-7]/.test(next)) {
    const oct = /^[0-7]{1,3}/.exec(inner.slice(slashIdx + 1))?.[0] ?? next;
    return { byte: Number.parseInt(oct, 8) & 0xff, nextIndex: slashIdx + oct.length };
  }
  return {
    byte: PDF_ESC_BYTES[next] ?? inner.charCodeAt(slashIdx + 1) & 0xff,
    nextIndex: slashIdx + 1,
  };
}

function decodeLiteralInnerBytes(inner: string): DecodedPdfString {
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && i + 1 < inner.length) {
      const esc = consumeLiteralEscape(inner, i);
      if (esc.byte !== null) bytes.push(esc.byte);
      i = esc.nextIndex;
      continue;
    }
    bytes.push(inner.charCodeAt(i) & 0xff);
  }
  return decodeByteArrayToText(Uint8Array.from(bytes));
}

function decodeHexInnerBytes(inner: string): DecodedPdfString {
  const compact = inner.replace(/\s+/g, "");
  if (/[^0-9A-Fa-f]/.test(compact)) {
    return { ok: false, value: "", reason: "invalid-hex" };
  }
  // ISO 32000-1 §7.3.4.3: odd-length hex strings assume a trailing 0 nibble.
  const padded = compact.length % 2 === 1 ? `${compact}0` : compact;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < padded.length; i += 2) {
    out[i / 2] = Number.parseInt(padded.slice(i, i + 2), 16);
  }
  return decodeByteArrayToText(out);
}

/**
 * Decodes any PDF literal or hex string token (including nested escapes, octal,
 * line continuations, odd-length hex, UTF-16BE/LE BOM, and UTF-8 BOM) (#1560).
 */
export function decodePdfStringFull(rawToken: string): DecodedPdfString {
  const trimmed = rawToken.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">") && !trimmed.startsWith("<<")) {
    return decodeHexInnerBytes(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return decodeLiteralInnerBytes(trimmed.slice(1, -1));
  }
  return { ok: false, value: "", reason: "unsupported-string-syntax" };
}

function findBalancedLiteralEnd(text: string, start: number): number {
  let depth = 1;
  let i = start + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return depth === 0 ? i : -1;
}

/** Parses a literal string, hex string, or indirect `N G R` reference starting at `start`. */
export function parsePdfValueTokenAt(text: string, start: number): ParsedTokenSpan | null {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
  const ch = text[i];
  if (ch === "(") {
    const end = findBalancedLiteralEnd(text, i);
    return end === -1 ? null : { end, kind: "literal", raw: text.slice(i, end) };
  }
  if (ch === "<" && text[i + 1] !== "<") {
    const close = text.indexOf(">", i + 1);
    return close === -1 ? null : { end: close + 1, kind: "hex", raw: text.slice(i, close + 1) };
  }
  const ref = /^(\d+)\s+(\d+)\s+R(?=$|[\s/<>[\]()])/.exec(text.slice(i));
  if (ref?.[1]) {
    return {
      end: i + ref[0].length,
      kind: "ref",
      raw: ref[0],
      refObjNum: Number.parseInt(ref[1], 10),
    };
  }
  return null;
}

function decodeAsciiHexStream(data: Uint8Array): Uint8Array | null {
  const digits: string[] = [];
  for (let i = 0; i < data.length; i++) {
    const b = data[i] ?? 0;
    if (b === 0x3e) break; // '>' EOD
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c || b === 0x00) {
      continue;
    }
    const ch = String.fromCharCode(b);
    if (!/[0-9A-Fa-f]/.test(ch)) return null;
    digits.push(ch);
  }
  if (digits.length % 2 === 1) digits.push("0");
  const out = new Uint8Array(digits.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(`${digits[i * 2]}${digits[i * 2 + 1]}`, 16);
  }
  return out;
}

function flushAscii85Tuple(group: readonly number[], out: number[], emitBytes: number): boolean {
  let val = 0;
  for (const d of group) val = val * 85 + d;
  if (val > 0xffffffff) return false;
  const tuple = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
  for (let j = 0; j < emitBytes; j++) out.push(tuple[j] ?? 0);
  return true;
}

function consumeAscii85Byte(b: number, group: number[], out: number[]): boolean {
  if (b === 0x7a && group.length === 0) {
    out.push(0, 0, 0, 0);
    return true;
  }
  if (b < 33 || b > 117) return false;
  group.push(b - 33);
  if (group.length < 5) return true;
  const ok = flushAscii85Tuple(group, out, 4);
  group.length = 0;
  return ok;
}

function decodeAscii85Stream(data: Uint8Array): Uint8Array | null {
  const out: number[] = [];
  const group: number[] = [];
  for (let i = 0; i < data.length; i++) {
    const b = data[i] ?? 0;
    if (b === 0x7e && data[i + 1] === 0x3e) break; // '~>' EOD
    if (b <= 0x20) continue;
    if (!consumeAscii85Byte(b, group, out)) return null;
  }
  if (group.length === 1) return null;
  if (group.length > 1) {
    const emit = group.length - 1;
    while (group.length < 5) group.push(84);
    flushAscii85Tuple(group, out, emit);
  }
  return Uint8Array.from(out);
}

function parseStreamFilters(dict: string): string[] | null {
  const arrInner = getPdfDictArrayInner(dict, "/Filter");
  if (arrInner !== undefined) {
    const names = [...arrInner.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1] ?? "");
    return names.length > 0 ? names : null;
  }
  const single = getPdfDictName(dict, "/Filter");
  return single ? [single.slice(1)] : [];
}

function applySingleStreamFilter(
  filter: string,
  current: Uint8Array,
): { ok: true; data: Uint8Array } | { ok: false; reason: string } {
  if (filter === "FlateDecode" || filter === "Fl") {
    const inflated = zlibInflateSync(current, MAX_DECODE_INFLATE_BYTES);
    return inflated ? { ok: true, data: inflated } : { ok: false, reason: "flate-inflate-failed" };
  }
  if (filter === "ASCIIHexDecode" || filter === "AHx") {
    const decoded = decodeAsciiHexStream(current);
    return decoded ? { ok: true, data: decoded } : { ok: false, reason: "ascii-hex-decode-failed" };
  }
  if (filter === "ASCII85Decode" || filter === "A85") {
    const decoded = decodeAscii85Stream(current);
    return decoded ? { ok: true, data: decoded } : { ok: false, reason: "ascii85-decode-failed" };
  }
  if (filter === "LZWDecode" || filter === "LZW") {
    try {
      return { ok: true, data: decodeTiffLzw(current, MAX_DECODE_INFLATE_BYTES) };
    } catch {
      return { ok: false, reason: "lzw-decode-failed" };
    }
  }
  return { ok: false, reason: `unsupported-filter:${filter}` };
}

/**
 * Decodes PDF stream bytes across single or chained filters (`/FlateDecode`,
 * `/ASCIIHexDecode`, `/ASCII85Decode`, `/LZWDecode` with default `/EarlyChange 1`,
 * and their abbreviations), reporting unsupported predictors/filters explicitly (#1560, #4039).
 */
export function decodePdfStreamBytes(
  dict: string,
  streamData: Uint8Array,
): { ok: true; data: Uint8Array; compressed: boolean } | { ok: false; reason: string } {
  const filters = parseStreamFilters(dict);
  if (filters === null) return { ok: false, reason: "invalid-filter-array" };
  if (filters.length === 0) return { ok: true, data: streamData, compressed: false };
  const parms = getPdfDictSubdict(dict, "/DecodeParms");
  const predictor = parms ? getPdfDictInt(parms, "/Predictor") : undefined;
  if (predictor !== undefined && predictor >= 2) {
    return { ok: false, reason: "unsupported-predictor" };
  }
  const earlyChange = parms
    ? getPdfDictInt(parms, "/EarlyChange")
    : getPdfDictInt(dict, "/EarlyChange");
  if (earlyChange === 0) {
    return { ok: false, reason: "unsupported-lzw-earlychange-0" };
  }
  let current: Uint8Array = streamData;
  for (const filter of filters) {
    const step = applySingleStreamFilter(filter, current);
    if (!step.ok) return step;
    current = step.data;
  }
  return { ok: true, data: current, compressed: true };
}

/** Replaces any single/chained stream `/Filter` and `/DecodeParms` with `/Filter /FlateDecode`. */
export function replaceFilterWithFlate(dict: string): string {
  const stripped = stripBalancedPdfDictEntry(dict, "/Filter").text;
  const noParms = stripBalancedPdfDictEntry(stripped, "/DecodeParms").text;
  return noParms.replace(/>>\s*$/, " /Filter /FlateDecode >>");
}
