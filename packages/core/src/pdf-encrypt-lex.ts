import { pdfNameBytes } from "./pdf-name-entries.js";
import {
  findDictionaryEnd,
  isPdfWhitespace,
  skipPdfArray,
  skipPdfLiteral,
  skipSpaceOrComments,
} from "./pdf-object-bounds.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export type PdfEncryptEntry =
  | { kind: "ref"; objectNumber: number; generationNumber: number }
  | { kind: "dict"; dictText: string }
  | { kind: "malformed" };

export interface DictScanResult {
  ok: boolean;
  isXref: boolean;
  encrypt: PdfEncryptEntry | null;
  dictEnd: number;
}

export function isDelimiter(byte: number | undefined): boolean {
  return (
    byte === 0x28 ||
    byte === 0x29 ||
    byte === 0x3c ||
    byte === 0x3e ||
    byte === 0x5b ||
    byte === 0x5d ||
    byte === 0x7b ||
    byte === 0x7d ||
    byte === 0x2f ||
    byte === 0x25
  );
}

export function isTokenBoundary(byte: number | undefined): boolean {
  return byte === undefined || isPdfWhitespace(byte) || isDelimiter(byte);
}

export function isDigit(byte: number | undefined): boolean {
  return byte !== undefined && byte >= 0x30 && byte <= 0x39;
}

export function startsWithAscii(bytes: Uint8Array, offset: number, token: Uint8Array): boolean {
  if (offset < 0 || offset + token.length > bytes.length) return false;
  for (let i = 0; i < token.length; i++) {
    if (bytes[offset + i] !== token[i]) return false;
  }
  return true;
}

export function findAscii(
  haystack: Uint8Array,
  needle: Uint8Array,
  from = 0,
  limit = haystack.length,
): number {
  const maxStart = Math.min(limit, haystack.length) - needle.length;
  const first = needle[0];
  if (first === undefined) return from;
  let pos = haystack.indexOf(first, from);
  while (pos !== -1 && pos <= maxStart) {
    if (startsWithAscii(haystack, pos, needle)) return pos;
    pos = haystack.indexOf(first, pos + 1);
  }
  return -1;
}

export function findLastAscii(haystack: Uint8Array, needle: Uint8Array, fromStart: number): number {
  const minStart = Math.max(0, fromStart);
  for (let i = haystack.length - needle.length; i >= minStart; i--) {
    if (startsWithAscii(haystack, i, needle)) return i;
  }
  return -1;
}

/** Fast byte-level precheck: true if `bytes` could contain `/Encrypt` (including `#xx` escapes). */
export function hasPossibleEncryptName(bytes: Uint8Array): boolean {
  let pos = bytes.indexOf(0x2f);
  while (pos !== -1 && pos + 3 < bytes.length) {
    const c1 = bytes[pos + 1];
    const c2 = bytes[pos + 2];
    const c3 = bytes[pos + 3];
    if (c1 === 0x45 && ((c2 === 0x6e && (c3 === 0x63 || c3 === 0x23)) || c2 === 0x23)) return true;
    if (c1 === 0x23 && c2 === 0x34 && c3 === 0x35) return true;
    pos = bytes.indexOf(0x2f, pos + 1);
  }
  return false;
}

export function readNameToken(bytes: Uint8Array, start: number, limit: number) {
  let end = start + 1;
  while (end < limit && !isPdfWhitespace(bytes[end]) && !isDelimiter(bytes[end])) end += 1;
  return { name: pdfNameBytes(decodeRawLatin1(bytes.subarray(start + 1, end))), end };
}

export function readUnsignedInt(
  bytes: Uint8Array,
  start: number,
  limit: number,
  maxDigits: number,
) {
  let end = start;
  while (end < limit && isDigit(bytes[end])) end += 1;
  if (end === start || end - start > maxDigits) return null;
  let value = 0;
  for (let i = start; i < end; i++) value = value * 10 + (bytes[i] - 0x30);
  return { value, end };
}

function parseEncryptValue(bytes: Uint8Array, start: number, limit: number) {
  if (bytes[start] === 0x3c && bytes[start + 1] === 0x3c) {
    const valEnd = findDictionaryEnd(bytes, start);
    if (valEnd === -1 || valEnd > limit) return null;
    return {
      entry: { kind: "dict" as const, dictText: decodeRawLatin1(bytes.subarray(start, valEnd)) },
      end: valEnd,
    };
  }
  if (!isDigit(bytes[start])) return null;
  const objNum = readUnsignedInt(bytes, start, limit, 10);
  if (!objNum || !isTokenBoundary(bytes[objNum.end])) return null;
  const genStart = skipSpaceOrComments(bytes, objNum.end);
  const genNum = readUnsignedInt(bytes, genStart, limit, 5);
  if (!genNum || !isTokenBoundary(bytes[genNum.end])) return null;
  const rPos = skipSpaceOrComments(bytes, genNum.end);
  if (rPos >= limit || bytes[rPos] !== 0x52 || !isTokenBoundary(bytes[rPos + 1])) return null;
  return {
    entry: { kind: "ref" as const, objectNumber: objNum.value, generationNumber: genNum.value },
    end: rPos + 1,
  };
}

function trySkipIndirectRef(bytes: Uint8Array, start: number, tokenEnd: number, limit: number) {
  if (!isDigit(bytes[start])) return tokenEnd;
  const num = readUnsignedInt(bytes, start, limit, 10);
  if (!num || num.end !== tokenEnd || !isTokenBoundary(bytes[num.end])) return tokenEnd;
  const gen = readUnsignedInt(bytes, skipSpaceOrComments(bytes, num.end), limit, 5);
  if (!gen || !isTokenBoundary(bytes[gen.end])) return tokenEnd;
  const rPos = skipSpaceOrComments(bytes, gen.end);
  return rPos < limit && bytes[rPos] === 0x52 && isTokenBoundary(bytes[rPos + 1])
    ? rPos + 1
    : tokenEnd;
}

function boundEnd(end: number, limit: number): number {
  return end === -1 || end > limit ? -1 : end;
}

function skipPdfValueBytes(bytes: Uint8Array, start: number, limit: number): number {
  const b = bytes[start];
  if (b === 0x3c) {
    if (bytes[start + 1] === 0x3c) return boundEnd(findDictionaryEnd(bytes, start), limit);
    const close = bytes.indexOf(0x3e, start + 1);
    return close === -1 || close >= limit ? -1 : close + 1;
  }
  if (b === 0x5b) return boundEnd(skipPdfArray(bytes, start), limit);
  if (b === 0x28) return boundEnd(skipPdfLiteral(bytes, start), limit);
  if (b === 0x2f) return readNameToken(bytes, start, limit).end;
  let end = start;
  while (end < limit && !isPdfWhitespace(bytes[end]) && !isDelimiter(bytes[end])) end += 1;
  return end > start ? trySkipIndirectRef(bytes, start, end, limit) : -1;
}

function failDictScan(
  isXref = false,
  encrypt: PdfEncryptEntry | null = null,
  dictEnd = -1,
): DictScanResult {
  return { ok: false, isXref, encrypt, dictEnd };
}

function stepTrailerDictEntry(
  bytes: Uint8Array,
  cursor: number,
  limit: number,
): { ok: boolean; cursor: number; isXref?: boolean; encrypt?: PdfEncryptEntry } {
  if (bytes[cursor] !== 0x2f) return { ok: false, cursor };
  const key = readNameToken(bytes, cursor, limit);
  const valStart = skipSpaceOrComments(bytes, key.end);
  if (valStart >= limit) {
    return key.name === "Encrypt"
      ? { ok: false, cursor: valStart, encrypt: { kind: "malformed" } }
      : { ok: false, cursor: valStart };
  }
  if (key.name === "Type" && bytes[valStart] === 0x2f) {
    const val = readNameToken(bytes, valStart, limit);
    return { ok: true, cursor: val.end, isXref: val.name === "XRef" };
  }
  if (key.name === "Encrypt") {
    const parsed = parseEncryptValue(bytes, valStart, limit);
    return parsed
      ? { ok: true, cursor: parsed.end, encrypt: parsed.entry }
      : { ok: false, cursor: valStart, encrypt: { kind: "malformed" } };
  }
  const next = skipPdfValueBytes(bytes, valStart, limit);
  return next === -1 ? { ok: false, cursor: valStart } : { ok: true, cursor: next };
}

export function scanTrailerDict(bytes: Uint8Array, dictStart: number): DictScanResult {
  if (bytes[dictStart] !== 0x3c || bytes[dictStart + 1] !== 0x3c) return failDictScan();
  const dictEnd = findDictionaryEnd(bytes, dictStart);
  if (dictEnd === -1) return failDictScan();
  const limit = dictEnd - 2;
  let cursor = skipSpaceOrComments(bytes, dictStart + 2);
  let isXref = false;
  let encrypt: PdfEncryptEntry | null = null;

  while (cursor < limit) {
    const step = stepTrailerDictEntry(bytes, cursor, limit);
    if (step.isXref) isXref = true;
    if (step.encrypt) encrypt = step.encrypt;
    if (!step.ok) return failDictScan(isXref, encrypt, dictEnd);
    cursor = skipSpaceOrComments(bytes, step.cursor);
  }
  return { ok: true, isXref, encrypt, dictEnd };
}
