import { VellumError } from "./errors.js";
import { findDictionaryEnd, isPdfWhitespace, skipSpaceOrComments } from "./pdf-object-bounds.js";
import { startsWithToken } from "./pdf-object-parser.js";
import { mergeTrailerMeta, type TrailerMeta } from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast } from "./pdf-raw-latin1.js";

const encoder = new TextEncoder();
const TRAILER = encoder.encode("trailer");
const START_XREF = encoder.encode("startxref");
export const MAX_EDIT_TRAILERS = 1024;
export const MAX_EDIT_TRAILER_BYTES = 1024 * 1024;

function limitExceeded(kind: "count" | "bytes", limit: number): never {
  throw new VellumError("PDF_TRAILER_LIMIT_EXCEEDED", "PDF edit trailer limit exceeded.", {
    details: { kind, limit },
  });
}

/** Receives only the sections outside indirect objects, in original file order. */
export class PdfEditTrailerReader {
  readonly meta: TrailerMeta = {};
  prevXref = -1;
  private count = 0;

  constructor(private readonly onTrailer?: (dict: Uint8Array) => void) {}

  read(section: Uint8Array): void {
    let i = 0;
    while (i < section.length) {
      i = skipSpaceOrComments(section, i);
      if (i === section.length) break;
      if (startsWithToken(section, i, TRAILER)) {
        i = this.readDictionary(section, i + TRAILER.length);
      } else if (startsWithToken(section, i, START_XREF)) {
        i = this.readXrefOffset(section, i + START_XREF.length);
      } else {
        // Skip an ordinary xref token without allocating a string per entry.
        while (i < section.length && !isPdfWhitespace(section[i]) && section[i] !== 0x25) i++;
      }
    }
  }

  private readDictionary(section: Uint8Array, cursor: number): number {
    const start = skipSpaceOrComments(section, cursor);
    if (section[start] !== 0x3c || section[start + 1] !== 0x3c) return start;
    if (++this.count > MAX_EDIT_TRAILERS) limitExceeded("count", MAX_EDIT_TRAILERS);
    const window = section.subarray(start, start + MAX_EDIT_TRAILER_BYTES);
    const length = findDictionaryEnd(window, 0);
    if (length < 0) {
      if (section.length - start > MAX_EDIT_TRAILER_BYTES) {
        limitExceeded("bytes", MAX_EDIT_TRAILER_BYTES);
      }
      throw new VellumError("PAGE_OPERATION_FAILED", "Incomplete PDF trailer dictionary.");
    }
    // Later revisions override only the keys they supply. Linearized files can
    // have /Root in their first trailer and just /Size and /ID in the last one.
    this.onTrailer?.(window.subarray(0, length));
    const current: TrailerMeta = {};
    mergeTrailerMeta(current, decodeLatin1Fast(window.subarray(0, length)));
    Object.assign(this.meta, current);
    return start + length;
  }

  private readXrefOffset(section: Uint8Array, cursor: number): number {
    const start = skipSpaceOrComments(section, cursor);
    let i = start;
    let value = 0;
    while (i < section.length && section[i] >= 48 && section[i] <= 57) {
      if (i - start < 10) value = value * 10 + section[i] - 48;
      i++;
    }
    if (i > start && i - start <= 10) this.prevXref = value;
    return i;
  }
}
