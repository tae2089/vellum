import { VellumError } from "./errors.js";
import {
  findAscii,
  findLastAscii,
  hasPossibleEncryptName,
  isDigit,
  isTokenBoundary,
  type PdfEncryptEntry,
  readUnsignedInt,
  scanTrailerDict,
  startsWithAscii,
} from "./pdf-encrypt-lex.js";
import { isPdfWhitespace, skipPdfLiteral, skipSpaceOrComments } from "./pdf-object-bounds.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { streamLengthField } from "./pdf-stream-length.js";

export type { PdfEncryptEntry };

export type PdfEncryptionState = "encrypted" | "unencrypted" | "unknown";

export interface PdfEncryptionInspection {
  state: PdfEncryptionState;
  lastEntry: PdfEncryptEntry | null;
}

const PDF_HEADER = encodeRawLatin1("%PDF-");
const EOF_MARKER = encodeRawLatin1("%%EOF");
const TRAILER_TOKEN = encodeRawLatin1("trailer");
const OBJ_TOKEN = encodeRawLatin1("obj");
const ENDOBJ_TOKEN = encodeRawLatin1("endobj");
const STREAM_TOKEN = encodeRawLatin1("stream");
const ENDSTREAM_TOKEN = encodeRawLatin1("endstream");
const STARTXREF_TOKEN = encodeRawLatin1("startxref");
const TAIL_WINDOW_BYTES = 65_536;
const EOF_SEARCH_WINDOW = 2_048;

function findValidEofOffset(bytes: Uint8Array): number {
  const eofIdx = findLastAscii(bytes, EOF_MARKER, bytes.length - EOF_SEARCH_WINDOW);
  if (eofIdx === -1) return -1;
  for (let i = eofIdx + EOF_MARKER.length; i < bytes.length; i++) {
    if (!isPdfWhitespace(bytes[i])) return -1;
  }
  return eofIdx;
}

function hasOnlyTrailerTailSuffix(bytes: Uint8Array, afterDict: number, eofIdx: number): boolean {
  let cursor = skipSpaceOrComments(bytes, afterDict);
  if (cursor === eofIdx) return true;
  if (!startsWithAscii(bytes, cursor, STARTXREF_TOKEN)) return false;
  if (!isTokenBoundary(bytes[cursor + STARTXREF_TOKEN.length])) return false;
  cursor = skipSpaceOrComments(bytes, cursor + STARTXREF_TOKEN.length);
  const offset = readUnsignedInt(bytes, cursor, eofIdx, 12);
  return offset !== null && skipSpaceOrComments(bytes, offset.end) === eofIdx;
}

function scanGapForTrailers(bytes: Uint8Array, from: number, to: number) {
  let cursor = skipSpaceOrComments(bytes, from);
  let sawTrailer = false;
  let lastEntry: PdfEncryptEntry | null = null;
  while (cursor < to) {
    if (bytes[cursor] === 0x25) {
      cursor = skipSpaceOrComments(bytes, cursor);
    } else if (bytes[cursor] === 0x28) {
      cursor = skipPdfLiteral(bytes, cursor);
    } else if (
      startsWithAscii(bytes, cursor, TRAILER_TOKEN) &&
      (cursor === from || isTokenBoundary(bytes[cursor - 1])) &&
      isTokenBoundary(bytes[cursor + TRAILER_TOKEN.length])
    ) {
      sawTrailer = true;
      const dictStart = skipSpaceOrComments(bytes, cursor + TRAILER_TOKEN.length);
      const scanned = scanTrailerDict(bytes, dictStart);
      if (!scanned.ok) return { ok: false, sawTrailer, lastEntry: scanned.encrypt };
      if (scanned.encrypt) lastEntry = scanned.encrypt;
      cursor = skipSpaceOrComments(bytes, scanned.dictEnd);
    } else {
      cursor += 1;
    }
  }
  return { ok: true, sawTrailer, lastEntry };
}

function readDigitsBefore(bytes: Uint8Array, fromEnd: number): number {
  let end = fromEnd;
  while (end >= 0 && isPdfWhitespace(bytes[end])) end -= 1;
  const digitEnd = end + 1;
  while (end >= 0 && isDigit(bytes[end])) end -= 1;
  return end + 1 === digitEnd ? -1 : end + 1;
}

function objHeaderStart(bytes: Uint8Array, objIdx: number): number {
  if (objIdx <= 0 || !isPdfWhitespace(bytes[objIdx - 1])) return -1;
  const genStart = readDigitsBefore(bytes, objIdx - 1);
  if (genStart === -1 || !isPdfWhitespace(bytes[genStart - 1])) return -1;
  const numStart = readDigitsBefore(bytes, genStart - 1);
  if (numStart === -1) return -1;
  return numStart === 0 || isPdfWhitespace(bytes[numStart - 1]) ? numStart : -1;
}

function nextObjTokenSkippingComments(bytes: Uint8Array, cursor: number, limit: number): number {
  let pos = cursor;
  while (pos < limit) {
    const idx = findAscii(bytes, OBJ_TOKEN, pos, limit);
    if (idx === -1) return -1;
    while (pos < idx) {
      if (bytes[pos] === 0x25) pos = skipSpaceOrComments(bytes, pos);
      else if (bytes[pos] === 0x28) pos = skipPdfLiteral(bytes, pos);
      else pos += 1;
    }
    if (pos === idx) return idx;
  }
  return -1;
}

function findNextTopLevelObj(bytes: Uint8Array, from: number, limit: number) {
  let cursor = from;
  while (cursor < limit) {
    const idx = nextObjTokenSkippingComments(bytes, cursor, limit);
    if (idx === -1) return null;
    if (isTokenBoundary(bytes[idx + OBJ_TOKEN.length])) {
      const headerStart = objHeaderStart(bytes, idx);
      if (headerStart >= from) return { headerStart, bodyStart: idx + OBJ_TOKEN.length };
    }
    cursor = idx + OBJ_TOKEN.length;
  }
  return null;
}

function advancePastStream(bytes: Uint8Array, dictStart: number, dictEnd: number, limit: number) {
  const cursor = skipSpaceOrComments(bytes, dictEnd);
  if (!startsWithAscii(bytes, cursor, STREAM_TOKEN)) return dictEnd;
  let dataStart = cursor + STREAM_TOKEN.length;
  if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) dataStart += 2;
  else if (bytes[dataStart] === 0x0a || bytes[dataStart] === 0x0d) dataStart += 1;
  else return dictEnd;

  const lengthField = streamLengthField(decodeRawLatin1(bytes.subarray(dictStart, dictEnd)));
  if (lengthField && /^\+?\d{1,10}$/.test(lengthField)) {
    const probe = skipSpaceOrComments(bytes, dataStart + Number(lengthField));
    if (probe < limit && startsWithAscii(bytes, probe, ENDSTREAM_TOKEN)) {
      return probe + ENDSTREAM_TOKEN.length;
    }
  }
  const endIdx = findAscii(bytes, ENDSTREAM_TOKEN, dataStart, limit);
  return endIdx === -1 ? -1 : endIdx + ENDSTREAM_TOKEN.length;
}

function inspectObjectBody(bytes: Uint8Array, objBodyStart: number, eofIdx: number) {
  const bodyStart = skipSpaceOrComments(bytes, objBodyStart);
  let afterBody = bodyStart;
  let isXref = false;
  let encrypt: PdfEncryptEntry | null = null;
  if (bytes[bodyStart] === 0x3c && bytes[bodyStart + 1] === 0x3c) {
    const scanned = scanTrailerDict(bytes, bodyStart);
    if (scanned.dictEnd === -1) return { ok: false, nextCursor: -1, isXref, encrypt };
    isXref = scanned.isXref;
    if (isXref && !scanned.ok)
      return { ok: false, nextCursor: -1, isXref, encrypt: scanned.encrypt };
    encrypt = isXref ? scanned.encrypt : null;
    afterBody = advancePastStream(bytes, bodyStart, scanned.dictEnd, eofIdx);
    if (afterBody === -1) return { ok: false, nextCursor: -1, isXref, encrypt };
  }
  const endObjIdx = findAscii(bytes, ENDOBJ_TOKEN, skipSpaceOrComments(bytes, afterBody), eofIdx);
  if (endObjIdx === -1) return { ok: false, nextCursor: -1, isXref, encrypt };
  return { ok: true, nextCursor: endObjIdx + ENDOBJ_TOKEN.length, isXref, encrypt };
}

function finalizeInspection(
  sawTrailerOrXref: boolean,
  lastEntry: PdfEncryptEntry | null,
): PdfEncryptionInspection {
  if (!sawTrailerOrXref) return { state: "unknown", lastEntry: null };
  return lastEntry ? { state: "encrypted", lastEntry } : { state: "unencrypted", lastEntry: null };
}

function inspectFullPdf(bytes: Uint8Array, eofIdx: number): PdfEncryptionInspection {
  let cursor = 0;
  let sawTrailerOrXref = false;
  let lastEntry: PdfEncryptEntry | null = null;

  while (cursor < eofIdx) {
    const obj = findNextTopLevelObj(bytes, cursor, eofIdx);
    const gap = scanGapForTrailers(bytes, cursor, obj ? obj.headerStart : eofIdx);
    if (!gap.ok) return { state: "unknown", lastEntry: gap.lastEntry };
    sawTrailerOrXref = sawTrailerOrXref || gap.sawTrailer;
    lastEntry = gap.lastEntry ?? lastEntry;
    if (!obj) break;

    const body = inspectObjectBody(bytes, obj.bodyStart, eofIdx);
    if (!body.ok) return { state: "unknown", lastEntry: body.encrypt };
    sawTrailerOrXref = sawTrailerOrXref || body.isXref;
    lastEntry = body.encrypt ?? lastEntry;
    cursor = body.nextCursor;
  }

  return finalizeInspection(sawTrailerOrXref, lastEntry);
}

function tryFastTailInspection(bytes: Uint8Array, eofIdx: number): PdfEncryptionInspection | null {
  if (bytes.length <= TAIL_WINDOW_BYTES) return null;
  const tailTrailer = findLastAscii(bytes, TRAILER_TOKEN, bytes.length - TAIL_WINDOW_BYTES);
  if (tailTrailer === -1) return null;
  if (
    !isTokenBoundary(bytes[tailTrailer - 1]) ||
    !isTokenBoundary(bytes[tailTrailer + TRAILER_TOKEN.length])
  ) {
    return null;
  }
  const dictStart = skipSpaceOrComments(bytes, tailTrailer + TRAILER_TOKEN.length);
  const scanned = scanTrailerDict(bytes, dictStart);
  if (!scanned.ok || !hasOnlyTrailerTailSuffix(bytes, scanned.dictEnd, eofIdx)) return null;
  if (scanned.encrypt) return { state: "encrypted", lastEntry: scanned.encrypt };
  return hasPossibleEncryptName(bytes) ? null : { state: "unencrypted", lastEntry: null };
}

/**
 * Inspects a PDF byte buffer and returns both its three-state encryption classification
 * (`"encrypted" | "unencrypted" | "unknown"`) and the last `/Encrypt` entry found.
 */
export function inspectPdfEncryptionState(bytes: Uint8Array): PdfEncryptionInspection {
  if (bytes.length < 8 || !startsWithAscii(bytes, 0, PDF_HEADER)) {
    return { state: "unknown", lastEntry: null };
  }
  const eofIdx = findValidEofOffset(bytes);
  if (eofIdx === -1) return { state: "unknown", lastEntry: null };
  return tryFastTailInspection(bytes, eofIdx) ?? inspectFullPdf(bytes, eofIdx);
}

/**
 * Deterministically detects whether a PDF is `"encrypted"`, `"unencrypted"`, or `"unknown"`.
 * Fail-closed: missing headers, truncated EOF/trailers, unparseable XRef streams, or malformed
 * `/Encrypt` entries always return `"unknown"`.
 */
export function detectPdfEncryptionState(bytes: Uint8Array): PdfEncryptionState {
  return inspectPdfEncryptionState(bytes).state;
}

/** Text-level equivalent of `detectPdfEncryptionState` for Latin-1 decoded PDF strings. */
export function detectPdfEncryptionStateFromText(text: string): PdfEncryptionState {
  return detectPdfEncryptionState(encodeRawLatin1(text));
}

/** Fail-closed boolean check: returns `true` when encryption state is `"encrypted"` or `"unknown"`. */
export function isPdfEncryptedOrUnknown(bytes: Uint8Array): boolean {
  return detectPdfEncryptionState(bytes) !== "unencrypted";
}

/** Throws `VellumError("PAGE_OPERATION_FAILED")` when PDF encryption state is `"encrypted"` or `"unknown"`. */
export function assertPdfUnencrypted(bytes: Uint8Array, operation: string): void {
  const state = detectPdfEncryptionState(bytes);
  if (state === "encrypted") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF is password-protected/encrypted. Decrypt it before editing.`,
    );
  }
  if (state === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF encryption status could not be determined.`,
    );
  }
}

/** Backward-compatible fail-closed check for text PDF trailers/XRef streams. */
export function hasTrailerEncryptEntry(text: string): boolean {
  return detectPdfEncryptionStateFromText(text) !== "unencrypted";
}

/** Backward-compatible fail-closed byte-level check for PDF trailers/XRef streams. */
export function hasTrailerEncryptBytes(bytes: Uint8Array): boolean {
  return isPdfEncryptedOrUnknown(bytes);
}
