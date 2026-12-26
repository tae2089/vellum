import {
  checkPdfDataLimit,
  MAX_OBJECT_STREAM_BYTES,
  MAX_OBJECT_STREAMS,
  MAX_OBJECTS_PER_STREAM,
  MAX_TOTAL_OBJECT_STREAM_BYTES,
  MAX_TOTAL_STREAM_OBJECTS,
  PdfDataBudget,
} from "./pdf-data-limits.js";
import {
  hasPdfByteToken,
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeLatin1Fast } from "./pdf-raw-latin1.js";

class ObjectStreamBudget {
  private streams = 0;
  private objects = 0;
  readonly bytes = new PdfDataBudget("object-stream-bytes", MAX_TOTAL_OBJECT_STREAM_BYTES);

  begin(count: number) {
    checkPdfDataLimit("object-streams", ++this.streams, MAX_OBJECT_STREAMS);
    checkPdfDataLimit("objects-per-stream", count, MAX_OBJECTS_PER_STREAM);
    this.objects += count;
    checkPdfDataLimit("stream-objects", this.objects, MAX_TOTAL_STREAM_OBJECTS);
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

function readObjStmPairs(
  headerText: string,
  count: number,
): Array<{ objNum: number; offset: number }> {
  const nums = headerText.trim().split(/\s+/).filter(Boolean);
  if (nums.length < count * 2) return [];
  const pairs: Array<{ objNum: number; offset: number }> = [];
  for (let i = 0; i < count; i++) {
    const objNum = Number.parseInt(nums[i * 2] ?? "", 10);
    const offset = Number.parseInt(nums[i * 2 + 1] ?? "", 10);
    if (!Number.isFinite(objNum) || objNum <= 0 || !Number.isFinite(offset) || offset < 0) {
      return [];
    }
    pairs.push({ objNum, offset });
  }
  return pairs;
}

function parseObjStmEntries(
  inflated: Uint8Array,
  count: number,
  first: number,
): ParsedIndirectObject[] {
  if (count <= 0) return [];
  if (first < 0 || first > inflated.byteLength) return [];
  const pairs = readObjStmPairs(decodeLatin1Fast(inflated.subarray(0, first)), count);
  const out: ParsedIndirectObject[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const cur = pairs[i];
    if (!cur) continue;
    const start = first + cur.offset;
    const nextOff =
      i + 1 < pairs.length ? (pairs[i + 1]?.offset ?? 0) : inflated.byteLength - first;
    const end = Math.min(inflated.byteLength, first + nextOff);
    if (start < first || end < start) continue;
    out.push({
      objectNumber: cur.objNum,
      generationNumber: 0,
      bodyBytes: inflated.subarray(start, end),
    });
  }
  return out;
}

function extractObjStmInnerObjects(
  obj: ParsedIndirectObject,
  budget: ObjectStreamBudget,
): ParsedIndirectObject[] {
  const sp = splitObjectStream(obj.bodyBytes);
  if (!sp) return [];
  const dictText = decodeLatin1Fast(obj.bodyBytes.subarray(0, sp.dictEnd));
  if (!/\/Type\s*\/ObjStm\b/.test(dictText)) return [];
  const nMatch = /\/N\s+(\d+)/.exec(dictText);
  const count = Number(nMatch?.[1] ?? 0);
  budget.begin(count);
  const firstMatch = /\/First\s+(\d+)/.exec(dictText);
  if (!count || !firstMatch?.[1] || !hasFlateOnlyFilter(dictText)) return [];
  const inflated = budget.bytes.decode(
    obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd),
    /\/Filter\b/.test(dictText),
    MAX_OBJECT_STREAM_BYTES,
  );
  if (!inflated) return [];
  return parseObjStmEntries(inflated, count, Number(firstMatch[1]));
}

/**
 * Expands top-level PDF indirect objects plus any compressed `/Type /ObjStm` streams
 * (with safe inflation caps) so metadata readers work identically on PDF 1.5+ files (#887).
 */
export function parseAllPdfObjects(pdfBytes: Uint8Array): ParsedIndirectObject[] {
  const topLevel = parseIndirectObjects(pdfBytes);
  if (!hasPdfByteToken(pdfBytes, "/ObjStm")) return topLevel;
  const merged = new Map<number, ParsedIndirectObject>();
  for (const obj of topLevel) merged.set(obj.objectNumber, obj);
  const budget = new ObjectStreamBudget();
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
