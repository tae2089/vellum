import { decodeLatin1Fast, decodeTrailerTail } from "./pdf-raw-latin1.js";

export interface ParsedIndirectObject {
  objectNumber: number;
  generationNumber: number;
  bodyBytes: Uint8Array;
}

export interface StreamSplit {
  dictEnd: number;
  streamTokenStart: number;
  dataStart: number;
  dataEnd: number;
  endstreamEnd: number;
}

const ASCII_ENCODER = new TextEncoder();
const STREAM_TOKEN = ASCII_ENCODER.encode("stream");
const ENDSTREAM_TOKEN = ASCII_ENCODER.encode("endstream");
const ENDOBJ_TOKEN = ASCII_ENCODER.encode("endobj");
const OBJ_TOKEN = ASCII_ENCODER.encode("obj");
const TOKEN_CACHE = new Map<string, Uint8Array>();

/** Returns true if the PDF byte buffer contains the given ASCII token without full Latin-1 decoding. */
export function hasPdfByteToken(bytes: Uint8Array, asciiToken: string): boolean {
  let needle = TOKEN_CACHE.get(asciiToken);
  if (!needle) {
    needle = ASCII_ENCODER.encode(asciiToken);
    TOKEN_CACHE.set(asciiToken, needle);
  }
  return findBytesIndex(bytes, needle) !== -1;
}

export function findBytesIndex(haystack: Uint8Array, needle: Uint8Array, fromIndex = 0): number {
  const nLen = needle.length;
  if (nLen === 0) return fromIndex;
  const first = needle[0];
  if (first === undefined) return -1;
  const limit = haystack.length - nLen;
  let pos = haystack.indexOf(first, fromIndex);
  while (pos !== -1 && pos <= limit) {
    let match = true;
    for (let j = 1; j < nLen; j++) {
      if (haystack[pos + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return pos;
    pos = haystack.indexOf(first, pos + 1);
  }
  return -1;
}

function isPdfWhitespace(byte: number | undefined): boolean {
  return (
    byte === 0x20 ||
    byte === 0x09 ||
    byte === 0x0a ||
    byte === 0x0d ||
    byte === 0x0c ||
    byte === 0x00
  );
}

function skipPdfLiteral(bytes: Uint8Array, openIdx: number): number {
  let depth = 1;
  let i = openIdx + 1;
  while (i < bytes.length && depth > 0) {
    const b = bytes[i];
    if (b === 0x5c) {
      i += 2;
      continue;
    }
    if (b === 0x28) depth += 1;
    else if (b === 0x29) depth -= 1;
    i += 1;
  }
  return i;
}

function skipPdfComment(bytes: Uint8Array, startIdx: number): number {
  let i = startIdx + 1;
  while (i < bytes.length && bytes[i] !== 0x0a && bytes[i] !== 0x0d) {
    i += 1;
  }
  return i;
}

/**
 * Finds the byte index immediately AFTER the matching `>>` of a PDF dictionary starting
 * at `startIdx`, skipping literal strings, hex strings, and comments.
 * Returns `-1` if no top-level dictionary is present at the next non-whitespace token.
 */
export function findDictionaryEnd(bytes: Uint8Array, startIdx: number): number {
  let i = startIdx;
  while (i < bytes.length && isPdfWhitespace(bytes[i])) i += 1;
  if (bytes[i] !== 0x3c || bytes[i + 1] !== 0x3c) return -1;

  let depth = 1;
  i += 2;
  while (i < bytes.length && depth > 0) {
    const b = bytes[i];
    if (b === 0x25) {
      i = skipPdfComment(bytes, i);
      continue;
    }
    if (b === 0x28) {
      i = skipPdfLiteral(bytes, i);
      continue;
    }
    if (b === 0x3c && bytes[i + 1] === 0x3c) {
      depth += 1;
      i += 2;
      continue;
    }
    if (b === 0x3e && bytes[i + 1] === 0x3e) {
      depth -= 1;
      i += 2;
      continue;
    }
    i += 1;
  }
  return depth === 0 ? i : -1;
}

function readDirectStreamLength(dictBytes: Uint8Array): number | null {
  const text = decodeLatin1Fast(dictBytes);
  // Match direct integer `/Length 123` (must NOT match indirect ref `/Length 12 0 R`).
  const match = /\/Length\s+(\d+)(?!\s+\d+\s+R)\b/.exec(text);
  if (!match?.[1]) return null;
  const val = Number.parseInt(match[1], 10);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

function startsWithToken(bytes: Uint8Array, offset: number, token: Uint8Array): boolean {
  if (offset + token.length > bytes.length) return false;
  for (let i = 0; i < token.length; i++) {
    if (bytes[offset + i] !== token[i]) return false;
  }
  return true;
}

function findEndstreamWithLength(
  bytes: Uint8Array,
  dataStart: number,
  directLen: number | null,
): number {
  if (directLen !== null) {
    let cursor = dataStart + directLen;
    while (cursor < bytes.length && isPdfWhitespace(bytes[cursor])) cursor += 1;
    if (startsWithToken(bytes, cursor, ENDSTREAM_TOKEN)) return cursor;
  }
  return findBytesIndex(bytes, ENDSTREAM_TOKEN, dataStart);
}

/**
 * Splits a PDF object body into dictionary + exact stream byte bounds using PDF grammar
 * (`>>` followed by `stream\r?\n`) and direct `/Length` when available.
 */
export function splitObjectStream(bodyBytes: Uint8Array): StreamSplit | null {
  const dictEnd = findDictionaryEnd(bodyBytes, 0);
  if (dictEnd === -1) return null;

  let cursor = dictEnd;
  while (cursor < bodyBytes.length && isPdfWhitespace(bodyBytes[cursor])) cursor += 1;
  if (!startsWithToken(bodyBytes, cursor, STREAM_TOKEN)) return null;

  const streamTokenStart = cursor;
  let dataStart = streamTokenStart + STREAM_TOKEN.length;
  if (bodyBytes[dataStart] === 0x0d && bodyBytes[dataStart + 1] === 0x0a) {
    dataStart += 2;
  } else if (bodyBytes[dataStart] === 0x0a || bodyBytes[dataStart] === 0x0d) {
    dataStart += 1;
  } else {
    return null;
  }

  const directLen = readDirectStreamLength(bodyBytes.subarray(0, dictEnd));
  const endIdx = findEndstreamWithLength(bodyBytes, dataStart, directLen);
  if (endIdx === -1) return null;

  const dataEnd =
    directLen !== null && dataStart + directLen <= endIdx
      ? dataStart + directLen
      : trimTrailingEol(bodyBytes, dataStart, endIdx);

  return {
    dictEnd,
    streamTokenStart,
    dataStart,
    dataEnd,
    endstreamEnd: endIdx + ENDSTREAM_TOKEN.length,
  };
}

function trimTrailingEol(bytes: Uint8Array, start: number, end: number): number {
  let cursor = end;
  if (cursor > start && bytes[cursor - 1] === 0x0a) {
    cursor -= 1;
    if (cursor > start && bytes[cursor - 1] === 0x0d) cursor -= 1;
  }
  return cursor;
}

/**
 * Parses top-level indirect objects (`N G obj ... endobj`) while skipping over binary
 * stream payloads so embedded `endobj` sequences inside attachments do not split objects.
 */
export function parseIndirectObjects(pdfBytes: Uint8Array): ParsedIndirectObject[] {
  const objects = new Map<number, ParsedIndirectObject>();
  const len = pdfBytes.length;
  let cursor = 0;

  while (cursor < len) {
    // Decode small header windows only instead of scanning the entire binary.
    const objPos = findNextObjStart(pdfBytes, cursor);
    if (!objPos) break;
    const { objectNumber, generationNumber, bodyStart } = objPos;
    const afterStream = skipStreamPayload(pdfBytes, bodyStart);
    const endObjIdx = findBytesIndex(pdfBytes, ENDOBJ_TOKEN, afterStream);
    if (endObjIdx === -1) break;
    objects.set(objectNumber, {
      objectNumber,
      generationNumber,
      bodyBytes: pdfBytes.subarray(bodyStart, endObjIdx),
    });
    cursor = endObjIdx + ENDOBJ_TOKEN.length;
  }
  return Array.from(objects.values()).sort((a, b) => a.objectNumber - b.objectNumber);
}

function skipStreamPayload(pdfBytes: Uint8Array, bodyStart: number): number {
  const dictEnd = findDictionaryEnd(pdfBytes, bodyStart);
  if (dictEnd === -1) return bodyStart;
  let cursor = dictEnd;
  while (cursor < pdfBytes.length && isPdfWhitespace(pdfBytes[cursor])) cursor += 1;
  if (!startsWithToken(pdfBytes, cursor, STREAM_TOKEN)) return dictEnd;

  let dataStart = cursor + STREAM_TOKEN.length;
  if (pdfBytes[dataStart] === 0x0d && pdfBytes[dataStart + 1] === 0x0a) dataStart += 2;
  else if (pdfBytes[dataStart] === 0x0a || pdfBytes[dataStart] === 0x0d) dataStart += 1;
  else return dictEnd;

  const directLen = readDirectStreamLength(pdfBytes.subarray(bodyStart, dictEnd));
  const endIdx = findEndstreamWithLength(pdfBytes, dataStart, directLen);
  return endIdx === -1 ? dictEnd : endIdx + ENDSTREAM_TOKEN.length;
}

function findNextObjStart(
  bytes: Uint8Array,
  from: number,
): { objectNumber: number; generationNumber: number; bodyStart: number } | null {
  let cursor = from;
  while (cursor < bytes.length) {
    const idx = findBytesIndex(bytes, OBJ_TOKEN, cursor);
    if (idx === -1) return null;
    const after = bytes[idx + 3];
    if (
      after !== undefined &&
      !isPdfWhitespace(after) &&
      after !== 0x3c &&
      after !== 0x5b &&
      after !== 0x28 &&
      after !== 0x2f
    ) {
      cursor = idx + 3;
      continue;
    }
    const header = parseObjHeaderBefore(bytes, idx);
    if (header) {
      return { ...header, bodyStart: idx + 3 };
    }
    cursor = idx + 3;
  }
  return null;
}

function readDigitsBackward(
  bytes: Uint8Array,
  fromEnd: number,
): { start: number; end: number; value: number } | null {
  let end = fromEnd;
  while (end >= 0 && isPdfWhitespace(bytes[end])) end -= 1;
  const digitEnd = end + 1;
  while (end >= 0 && (bytes[end] ?? 0) >= 0x30 && (bytes[end] ?? 0) <= 0x39) end -= 1;
  const digitStart = end + 1;
  if (digitStart === digitEnd) return null;
  const text = String.fromCharCode(...bytes.subarray(digitStart, digitEnd));
  return { start: digitStart, end: digitEnd, value: Number.parseInt(text, 10) };
}

function parseObjHeaderBefore(
  bytes: Uint8Array,
  objIdx: number,
): { objectNumber: number; generationNumber: number } | null {
  if (objIdx <= 0 || !isPdfWhitespace(bytes[objIdx - 1])) return null;
  const gen = readDigitsBackward(bytes, objIdx - 1);
  if (!gen || !isPdfWhitespace(bytes[gen.start - 1])) return null;
  const num = readDigitsBackward(bytes, gen.start - 1);
  if (!num) return null;
  if (num.start > 0 && !isPdfWhitespace(bytes[num.start - 1])) return null;
  return { objectNumber: num.value, generationNumber: gen.value };
}

/** Returns true if the PDF trailer contains an `/Encrypt` entry. */
export function hasTrailerEncryptEntry(text: string): boolean {
  const trailerIdx = text.lastIndexOf("trailer");
  if (trailerIdx !== -1) {
    return /\/Encrypt\s+\d+\s+\d+\s+R/.test(text.slice(trailerIdx));
  }
  return /\/Type\s*\/XRef[\s\S]*\/Encrypt\s+\d+\s+\d+\s+R/.test(text);
}

/**
 * Fast byte-level check for an `/Encrypt` entry in the PDF trailer.
 * Checks only the 64 KiB tail first and short-circuits unencrypted large PDFs
 * with a byte scan before falling back to full Latin-1 decoding.
 */
export function hasTrailerEncryptBytes(bytes: Uint8Array): boolean {
  const tailLen = 65_536;
  if (hasTrailerEncryptEntry(decodeTrailerTail(bytes, tailLen))) return true;
  if (bytes.length <= tailLen) return false;
  if (!hasPdfByteToken(bytes, "/Encrypt")) return false;
  return hasTrailerEncryptEntry(decodeLatin1Fast(bytes));
}

/**
 * Returns true if the PDF uses compressed object streams (`/Type /ObjStm`)
 * or cross-reference streams (`/Type /XRef`) that cannot be rewritten naively.
 */
export function hasCompressedObjectOrXrefStream(text: string): boolean {
  return /\/Type\s*\/(?:ObjStm|XRef)\b/.test(text);
}
