import { VellumError } from "./errors.js";
import { attachmentFields } from "./pdf-attachment-values.js";
import { checkPdfDataLimit, type PdfDataBudget } from "./pdf-data-limits.js";
import { findDictionaryEnd, skipSpaceOrComments } from "./pdf-object-bounds.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast, decodeRawLatin1, decodeTrailerTail } from "./pdf-raw-latin1.js";
import { MAX_XREF_ROWS, readXrefStream } from "./pdf-xref-stream.js";

type Entry = { type: number; position: number; index: number };
type Emit = (id: number, type: number, position: number, index: number) => void;
type Fields = ReadonlyMap<string, string>;

function fields(bytes: Uint8Array) {
  checkPdfDataLimit("xref-dictionary-bytes", bytes.length, 1024 * 1024);
  return attachmentFields(stripPdfComments(decodeRawLatin1(bytes)).trim());
}

function pointer(value?: string) {
  return value && /^\d{1,10}$/.test(value) ? Number(value) : undefined;
}

function subsection(first: number, count: number, token: () => string | undefined, emit: Emit) {
  for (let i = 0; i < count; i++) {
    const location = pointer(token());
    const generation = pointer(token());
    const state = token();
    if (location === undefined || generation === undefined || (state !== "f" && state !== "n")) {
      return false;
    }
    emit(first + i, state === "n" ? 1 : 0, location, generation);
  }
  return true;
}

// Classic sections may supersede compressed entries, mark objects free,
// or supply the trailer of a hybrid-reference revision.
function classic(bytes: Uint8Array, offset: number, emit: Emit): Fields | undefined {
  let pos = offset + 4;
  function token() {
    const start = skipSpaceOrComments(bytes, pos);
    const word = /^[a-z0-9]{1,10}/.exec(decodeLatin1Fast(bytes.subarray(start, start + 11)))?.[0];
    pos = start + (word?.length ?? 0);
    return word;
  }
  while (pos < bytes.length) {
    const first = token();
    if (first === "trailer") {
      const start = skipSpaceOrComments(bytes, pos);
      const end = findDictionaryEnd(bytes, start);
      if (end < 0) return;
      return fields(bytes.subarray(start, end));
    }
    const id = pointer(first);
    const count = pointer(token());
    if (id === undefined || count === undefined) return;
    if (!subsection(id, count, token, emit)) return;
  }
}

/** Walk backwards from startxref. The first row for each number wins, including frees. */
export function currentXref(
  bytes: Uint8Array,
  byOffset: ReadonlyMap<number, ParsedIndirectObject>,
  budget: PdfDataBudget,
): ReadonlyMap<number, Entry> | undefined {
  const tail = decodeTrailerTail(bytes);
  const start = tail.lastIndexOf("startxref");
  if (start < 0) return;
  let pos = pointer(/^startxref\s+(\d{1,10})\b/.exec(tail.slice(start))?.[1]);
  const visited = new Set<number>();
  const rows = new Map<number, Entry>();
  let count = 0;
  let hasStream = false;

  function unresolved(): undefined {
    // A known stream revision must never fall back to an obsolete object.
    if (hasStream)
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Unable to read the active PDF cross-reference chain.",
      );
    return undefined;
  }

  function visit(offset: number) {
    if (offset >= bytes.length || visited.has(offset)) return false;
    visited.add(offset);
    checkPdfDataLimit("xref-sections", visited.size, 1024);
    return true;
  }

  function stream(offset: number, emit: Emit) {
    const obj = byOffset.get(offset);
    if (!obj) return;
    const sp = splitObjectStream(obj.bodyBytes);
    if (!sp) return;
    const dict = fields(obj.bodyBytes.subarray(0, sp.dictEnd));
    const raw = obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd);
    if (dict.get("Type") !== "/XRef") return;
    hasStream = true;
    if (!readXrefStream(dict, raw, budget, emit)) return unresolved();
    return dict;
  }

  function section(offset: number, emit: Emit) {
    if (decodeLatin1Fast(bytes.subarray(offset, offset + 4)) !== "xref") {
      return stream(offset, emit);
    }
    const dict = classic(bytes, offset, emit);
    // A hybrid supplement overrides placeholder free rows in the same revision.
    const hybrid = pointer(dict?.get("XRefStm"));
    if (hybrid) {
      hasStream = true;
      if (!visit(hybrid) || !stream(hybrid, emit)) return unresolved();
    }
    return dict;
  }

  while (pos !== undefined && pos !== 0) {
    if (!visit(pos)) return unresolved();
    const revision = new Map<number, Entry>();
    const emit: Emit = (id, type, position, index) => {
      checkPdfDataLimit("xref-rows", ++count, MAX_XREF_ROWS);
      if (id && !rows.has(id)) revision.set(id, { type, position, index });
    };
    const dict = section(pos, emit);
    if (!dict) return unresolved();
    for (const [id, entry] of revision) rows.set(id, entry);
    pos = pointer(dict.get("Prev"));
  }
  // Older, table-only fixtures may carry compressed objects without type-2 rows.
  return hasStream ? rows : undefined;
}
