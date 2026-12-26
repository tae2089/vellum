import { VellumError } from "./errors.js";
import { attachmentReference } from "./pdf-attachment-values.js";
import { skipPdfValue } from "./pdf-dict-strip.js";
import { findDictionaryEnd, skipSpaceOrComments } from "./pdf-object-bounds.js";
import {
  type ParsedIndirectObject,
  splitObjectStream,
  startsWithToken,
} from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";

const STREAM = new TextEncoder().encode("stream");

function invalidLength(): never {
  throw new VellumError("PAGE_OPERATION_FAILED", "Cannot resolve the PDF stream's byte length.");
}

// Only the outer stream dictionary owns the byte count. Keep names inside
// strings, arrays and nested dictionaries intact when replacing the reference.
function indirectLength(bytes: Uint8Array) {
  const dictEnd = findDictionaryEnd(bytes, 0);
  if (dictEnd < 0 || !startsWithToken(bytes, skipSpaceOrComments(bytes, dictEnd), STREAM)) return;
  const dict = stripPdfComments(decodeRawLatin1(bytes.subarray(0, dictEnd))).trim();
  let start = 2;
  while (start < dict.length - 2) {
    while (/\s/.test(dict[start] ?? "")) start++;
    if (dict[start] !== "/") return;
    const keyEnd = skipPdfValue(dict, start);
    const end = skipPdfValue(dict, keyEnd);
    if (end <= keyEnd) return;
    if (dict.slice(start, keyEnd) === "/Length") {
      const ref = dict.slice(keyEnd, end).trim();
      if (!/^\d+\s+\d+\s+R$/.test(ref)) return;
      return { ref, dictEnd, rest: dict.slice(2, start) + dict.slice(end) };
    }
    start = end;
  }
}

function readByteCount(bytes: Uint8Array) {
  const start = skipSpaceOrComments(bytes, 0);
  const count = /^\+?\d{1,10}/.exec(decodeRawLatin1(bytes.subarray(start, start + 11)))?.[0];
  if (!count || skipSpaceOrComments(bytes, start + count.length) !== bytes.length) invalidLength();
  return Number(count);
}

/** Resolve before writers split streams or discard objects that supplied lengths.
 * A payload may itself contain the words endstream and endobj. */
export function resolveRewriteLengths(objects: ParsedIndirectObject[]): ParsedIndirectObject[] {
  let byId: Map<number, ParsedIndirectObject> | undefined;
  return objects.map((obj) => {
    const { bodyBytes } = obj;
    const field = indirectLength(bodyBytes);
    if (!field) return obj;
    byId ??= new Map(objects.map((entry) => [entry.objectNumber, entry]));
    const source = attachmentReference(field.ref, byId);
    if (!source) invalidLength();
    const length = readByteCount(source.bodyBytes);
    if (!splitObjectStream(bodyBytes, length)) invalidLength();
    // Put the validated count first so downstream readers see it before any
    // similarly named entries in nested dictionaries or literal strings.
    const header = encodeRawLatin1(`\n<< /Length ${length} ${field.rest}`);
    const tail = bodyBytes.subarray(field.dictEnd);
    const rewritten = new Uint8Array(header.length + tail.length);
    rewritten.set(header);
    rewritten.set(tail, header.length);
    return { ...obj, bodyBytes: rewritten };
  });
}
