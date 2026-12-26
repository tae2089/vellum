import { VellumError } from "./errors.js";
import { currentXref } from "./pdf-current-xref.js";
import {
  checkPdfDataLimit,
  MAX_OBJECT_STREAM_BYTES,
  MAX_OBJECT_STREAMS,
  MAX_OBJECTS_PER_STREAM,
  MAX_TOTAL_OBJECT_STREAM_BYTES,
  MAX_TOTAL_STREAM_OBJECTS,
  PdfDataBudget,
} from "./pdf-data-limits.js";
import { isPdfWhitespace, skipSpaceOrComments } from "./pdf-object-bounds.js";
import {
  hasPdfByteToken,
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast } from "./pdf-raw-latin1.js";

// Allow 32 bytes per pair at the existing maximum of 8,192 entries.
const MAX_HEADER_BYTES = 256 * 1024;
const MAX_TOTAL_BODY_BYTES = 48 * 1024 * 1024;

class ObjectStreamBudget {
  private streams = 0;
  private objects = 0;
  private bodyBytes = 0;
  readonly bytes = new PdfDataBudget("object-stream-bytes", MAX_TOTAL_OBJECT_STREAM_BYTES);

  begin(count: number) {
    checkPdfDataLimit("object-streams", ++this.streams, MAX_OBJECT_STREAMS);
    checkPdfDataLimit("objects-per-stream", count, MAX_OBJECTS_PER_STREAM);
    this.objects += count;
    checkPdfDataLimit("stream-objects", this.objects, MAX_TOTAL_STREAM_OBJECTS);
  }

  reserveBodies(length: number) {
    this.bodyBytes += length;
    checkPdfDataLimit("object-stream-body-bytes", this.bodyBytes, MAX_TOTAL_BODY_BYTES);
  }
}

function hasFlateOnlyFilter(dictText: string): boolean {
  const arr = /\/Filter\s*\[\s*([^\]]*)\]/.exec(dictText);
  if (arr?.[1]) {
    const tokens = arr[1].trim().split(/\s+/).filter(Boolean);
    return tokens.length === 1 && tokens[0] === "/FlateDecode";
  }
  const single = /\/Filter\s*(\/[A-Za-z0-9]+)/.exec(dictText);
  return !single?.[1] || single[1] === "/FlateDecode";
}

function invalidLayout(): never {
  throw new VellumError("PAGE_OPERATION_FAILED", "Invalid PDF object stream layout.");
}

/** Parse exactly /N pairs, without splitting or decoding the entire header. */
function readObjStmPairs(header: Uint8Array, count: number, bodyLength: number) {
  let cursor = 0;
  function integer(): number {
    cursor = skipSpaceOrComments(header, cursor);
    if (header[cursor] === 0x2b) cursor++;
    const start = cursor;
    let value = 0;
    while (cursor < header.length && header[cursor] >= 48 && header[cursor] <= 57) {
      value = value * 10 + header[cursor++] - 48;
    }
    if (start === cursor || !Number.isSafeInteger(value)) invalidLayout();
    if (cursor < header.length && !isPdfWhitespace(header[cursor]) && header[cursor] !== 0x25) {
      invalidLayout();
    }
    return value;
  }

  const pairs: Array<{ objNum: number; offset: number }> = [];
  let previous = -1;
  for (let i = 0; i < count; i++) {
    const objNum = integer();
    const offset = integer();
    if (objNum === 0 || (i === 0 && offset !== 0) || offset <= previous || offset >= bodyLength) {
      invalidLayout();
    }
    pairs.push({ objNum, offset });
    previous = offset;
  }
  if (skipSpaceOrComments(header, cursor) !== header.length) invalidLayout();
  return pairs;
}

function parseObjStmEntries(
  inflated: Uint8Array,
  count: number,
  first: number,
  budget: ObjectStreamBudget,
): ParsedIndirectObject[] {
  if (first >= inflated.byteLength) invalidLayout();
  const body = inflated.subarray(first);
  const pairs = readObjStmPairs(inflated.subarray(0, first), count, body.length);
  // Zero-based, strictly increasing offsets partition the body exactly once.
  // Charge all entries, even those superseded by a newer indirect object.
  budget.reserveBodies(body.length);
  return pairs.map(({ objNum, offset }, i) => ({
    objectNumber: objNum,
    generationNumber: 0,
    bodyBytes: body.subarray(offset, pairs[i + 1]?.offset ?? body.length),
  }));
}

function extractObjStmInnerObjects(
  obj: ParsedIndirectObject,
  budget: ObjectStreamBudget,
): ParsedIndirectObject[] {
  const sp = splitObjectStream(obj.bodyBytes);
  if (!sp) return [];
  const dictText = stripPdfComments(decodeLatin1Fast(obj.bodyBytes.subarray(0, sp.dictEnd)));
  if (!/\/Type\s*\/ObjStm\b/.test(dictText)) return [];
  const nMatch = /\/N\s+\+?(\d+)/.exec(dictText);
  const count = Number(nMatch?.[1] ?? 0);
  budget.begin(count);
  if (!count || !hasFlateOnlyFilter(dictText)) return [];
  const firstMatch = /\/First\s+\+?(\d+)(?=[\s/>])/.exec(dictText);
  if (!firstMatch) invalidLayout();
  const first = Number(firstMatch[1]);
  checkPdfDataLimit("object-stream-header-bytes", first, MAX_HEADER_BYTES);
  const inflated = budget.bytes.decode(
    obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd),
    /\/Filter\b/.test(dictText),
    MAX_OBJECT_STREAM_BYTES,
  );
  if (!inflated) return [];
  return parseObjStmEntries(inflated, count, first, budget);
}

function resolveCurrentObjects(
  rows: NonNullable<ReturnType<typeof currentXref>>,
  offsets: ReadonlyMap<number, ParsedIndirectObject>,
  budget: ObjectStreamBudget,
) {
  const active = new Map<number, ParsedIndirectObject>();
  for (const [id, row] of rows) {
    if (row.type !== 1) continue;
    const obj = offsets.get(row.position);
    if (obj?.objectNumber === id && obj.generationNumber === row.index) active.set(id, obj);
  }
  // Type 2 points to a specific slot in the current version of the stream.
  // Do not use another definition just because its bytes appear later.
  const expanded = new Map<number, ParsedIndirectObject[]>();
  for (const [id, row] of rows) {
    if (row.type !== 2) continue;
    const container = active.get(row.position);
    if (!container || rows.get(row.position)?.type !== 1) continue;
    let entries = expanded.get(row.position);
    if (!entries) {
      entries = extractObjStmInnerObjects(container, budget);
      expanded.set(row.position, entries);
    }
    const inner = entries[row.index];
    if (inner?.objectNumber === id) active.set(id, inner);
  }
  return [...active.values()].sort((a, b) => a.objectNumber - b.objectNumber);
}

/**
 * Expands top-level PDF indirect objects plus any compressed `/Type /ObjStm` streams
 * (with safe inflation caps) so metadata readers work identically on PDF 1.5+ files (#887).
 */
export function parseAllPdfObjects(pdfBytes: Uint8Array): ParsedIndirectObject[] {
  const budget = new ObjectStreamBudget();
  const offsets = hasPdfByteToken(pdfBytes, "/XRef")
    ? new Map<number, ParsedIndirectObject>()
    : undefined;
  const topLevel = parseIndirectObjects(pdfBytes, undefined, offsets);
  if (offsets) {
    const xref = currentXref(pdfBytes, offsets, budget.bytes);
    if (xref) return resolveCurrentObjects(xref, offsets, budget);
  }

  if (!hasPdfByteToken(pdfBytes, "/ObjStm")) return topLevel;

  // Preserve best-effort extraction from table-only PDFs and partial byte fragments (#887).
  const merged = new Map<number, ParsedIndirectObject>();
  for (const obj of topLevel) merged.set(obj.objectNumber, obj);
  for (const obj of topLevel) {
    for (const inner of extractObjStmInnerObjects(obj, budget)) {
      if (!merged.has(inner.objectNumber)) merged.set(inner.objectNumber, inner);
    }
  }
  return [...merged.values()].sort((a, b) => a.objectNumber - b.objectNumber);
}

/**
 * Extracts `/Root N 0 R` from classic trailers OR `/Type /XRef` stream dictionaries (#887).
 */
export function findCatalogObjNumAcrossXref(
  pdfBytes: Uint8Array,
  objects: readonly ParsedIndirectObject[],
): number | null {
  const tailText = decodeLatin1Fast(pdfBytes.subarray(Math.max(0, pdfBytes.byteLength - 65536)));
  const trailerRoot = [...tailText.matchAll(/\/Root\s+(\d+)\s+\d+\s+R\b/g)].at(-1)?.[1];
  if (trailerRoot) return Number.parseInt(trailerRoot, 10);
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (!obj) continue;
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeLatin1Fast(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    if (/\/Type\s*\/XRef\b/.test(dict)) {
      const m = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(dict);
      if (m?.[1]) return Number.parseInt(m[1], 10);
    }
  }
  return null;
}

/** Returns true if a byte array contains a PDF `/ObjStm` token (for tests/diagnostics). */
export function hasObjStmToken(bytes: Uint8Array): boolean {
  return hasPdfByteToken(bytes, "/ObjStm") && hasPdfByteToken(bytes, "/First");
}
