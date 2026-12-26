import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { findDictionaryEnd, isPdfWhitespace, skipSpaceOrComments } from "./pdf-object-bounds.js";
import {
  type ParsedIndirectObject,
  type StreamSplit,
  splitObjectStream,
  startsWithToken,
} from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { scanPdfReferences } from "./pdf-reference-scan.js";
import { sha256Bytes } from "./pdf-sha.js";
import { streamLengthField } from "./pdf-stream-length.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "./worker/binary-wasm-bridge.js";
import { analyzePdfGcWithWasm, type WasmPdfGcReport } from "./worker/binary-wasm-extra.js";

export interface StreamDedupResult {
  objects: ParsedIndirectObject[];
  deduplicatedStreamCount: number;
  remap: Map<number, number>;
}

const STREAM = new TextEncoder().encode("stream");
const ENDSTREAM_LENGTH = "endstream".length;
type ObjectIndex = ReadonlyMap<number, ParsedIndirectObject>;

// Do not guess which generation or definition is active if the caller still
// has more than one object with the same number.
function uniqueObjects(objects: ParsedIndirectObject[]) {
  const byId = new Map<number, ParsedIndirectObject>();
  const repeated = new Set<number>();
  for (const obj of objects) {
    const id = obj.objectNumber;
    if (repeated.has(id)) continue;
    if (byId.has(id)) {
      byId.delete(id);
      repeated.add(id);
    } else byId.set(id, obj);
  }
  return byId;
}

function declaredLength(value: string, objects: ObjectIndex): number | null {
  if (/^\+?\d+$/.test(value)) return Number(value);
  const ref = scanPdfReferences(value).next().value;
  if (ref?.start !== 0 || ref.end !== value.length) return null;
  const target = objects.get(ref.objectNumber);
  if (!target || target.generationNumber !== ref.generationNumber) return null;
  const bytes = target.bodyBytes;
  let i = skipSpaceOrComments(bytes, 0);
  if (bytes[i] === 0x2b) i++;
  const start = i;
  let length = 0;
  while (i < bytes.length && bytes[i] >= 0x30 && bytes[i] <= 0x39) {
    length = length * 10 + bytes[i++] - 0x30;
  }
  return i > start && skipSpaceOrComments(bytes, i) === bytes.length ? length : null;
}

function hasExactBoundary(bytes: Uint8Array, split: StreamSplit) {
  const start = split.dataEnd;
  const gap = split.endstreamEnd - ENDSTREAM_LENGTH - start;
  if (gap === 0) return true;
  if (gap === 1) return bytes[start] === 0x0a || bytes[start] === 0x0d;
  return gap === 2 && bytes[start] === 0x0d && bytes[start + 1] === 0x0a;
}

function readStream(obj: ParsedIndirectObject, objects: ObjectIndex) {
  const bytes = obj.bodyBytes;
  const end = findDictionaryEnd(bytes, 0);
  if (end < 0 || !startsWithToken(bytes, skipSpaceOrComments(bytes, end), STREAM)) return null;
  let start = 0;
  while (isPdfWhitespace(bytes[start])) start++;
  const dict = decodeRawLatin1(bytes.subarray(start, end));
  const value = streamLengthField(dict);
  if (!value) return null;
  const length = declaredLength(value, objects);
  if (length === null || !Number.isSafeInteger(length)) return null;
  const split = splitObjectStream(bytes, length);
  if (!split || !hasExactBoundary(bytes, split)) return null;
  return { split, dictionary: dict };
}

/** Read the unique top-level byte count, never a literal or a nested /Length.
 * A missing or ambiguous count leaves the stream out of deduplication. */
export function verifiedStreamSplit(
  obj: ParsedIndirectObject,
  objects: ObjectIndex,
): StreamSplit | null {
  return readStream(obj, objects)?.split ?? null;
}

interface Candidate {
  obj: ParsedIndirectObject;
  dictionary: string;
  payload: Uint8Array;
}

function candidate(obj: ParsedIndirectObject, objects: ObjectIndex): Candidate | null {
  const stream = readStream(obj, objects);
  if (!stream) return null;
  return {
    obj,
    dictionary: stream.dictionary,
    payload: obj.bodyBytes.subarray(stream.split.dataStart, stream.split.dataEnd),
  };
}

function identical(a: Candidate, b: Candidate): boolean {
  if (
    a.obj.generationNumber !== b.obj.generationNumber ||
    a.dictionary !== b.dictionary ||
    a.payload.length !== b.payload.length
  )
    return false;
  for (let i = 0; i < a.payload.length; i++) {
    if (a.payload[i] !== b.payload[i]) return false;
  }
  return true;
}

function remapIndirectRefs(
  bodyBytes: Uint8Array,
  remap: ReadonlyMap<number, number>,
  objects: ObjectIndex,
): Uint8Array {
  // Only the leading dictionary can hold references in a stream object,
  // even when its payload cannot be split reliably.
  const end = findDictionaryEnd(bodyBytes, 0);
  const origDict = decodeRawLatin1(end < 0 ? bodyBytes : bodyBytes.subarray(0, end));
  const parts: string[] = [];
  let offset = 0;
  for (const ref of scanPdfReferences(origDict)) {
    const target = remap.get(ref.objectNumber);
    if (
      target === undefined ||
      objects.get(ref.objectNumber)?.generationNumber !== ref.generationNumber
    )
      continue;
    parts.push(origDict.slice(offset, ref.start), String(target));
    offset = ref.numberEnd;
  }
  if (offset === 0) return bodyBytes;
  parts.push(origDict.slice(offset));
  const nextDict = parts.join("");
  if (end < 0) return encodeRawLatin1(nextDict);
  return concatBytes([encodeRawLatin1(nextDict), bodyBytes.subarray(end)]);
}

function applyRemap(
  objects: ParsedIndirectObject[],
  remap: Map<number, number>,
  index: ObjectIndex,
): StreamDedupResult {
  if (remap.size === 0) return { objects, deduplicatedStreamCount: 0, remap };
  const kept = objects.filter((obj) => !remap.has(obj.objectNumber));
  const remapped = kept.map((obj) => ({
    ...obj,
    bodyBytes: remapIndirectRefs(obj.bodyBytes, remap, index),
  }));
  return { objects: remapped, deduplicatedStreamCount: remap.size, remap };
}

/** Bucket by length before hashing, then verify each proposed match byte for byte. */
export function deduplicatePdfStreams(objects: ParsedIndirectObject[]): StreamDedupResult {
  const index = uniqueObjects(objects);
  const byLength = new Map<number, Candidate[]>();
  for (const obj of index.values()) {
    const item = candidate(obj, index);
    if (!item) continue;
    const length = item.payload.byteLength;
    const bucket = byLength.get(length);
    if (bucket) bucket.push(item);
    else byLength.set(length, [item]);
  }

  const remap = new Map<number, number>();
  for (const bucket of byLength.values()) {
    if (bucket.length < 2) continue;
    const canonicalByKey = new Map<string, Candidate>();
    for (const item of bucket) {
      const compositeKey = `${item.obj.generationNumber}\n${item.dictionary}\n${bytesToHex(sha256Bytes(item.payload))}`;
      const canonical = canonicalByKey.get(compositeKey);
      if (!canonical) canonicalByKey.set(compositeKey, item);
      else if (identical(item, canonical))
        remap.set(item.obj.objectNumber, canonical.obj.objectNumber);
    }
  }

  return applyRemap(objects, remap, index);
}

/**
 * Attempts PDF GC/dedup analysis via `vellum_core.wasm` when the document meets the
 * binary WASM size threshold, returning `null` to trigger pure-TS fallback otherwise.
 */
export function tryAnalyzePdfGcWithWasm(pdfBytes: Uint8Array): WasmPdfGcReport | null {
  if (pdfBytes.byteLength < DEFAULT_BINARY_WASM_THRESHOLD_BYTES) return null;
  try {
    return analyzePdfGcWithWasm(pdfBytes);
  } catch {
    return null;
  }
}

/**
 * Applies duplicate-stream mappings produced by `vellum_rs_analyze_pdf_gc_json`,
 * after confirming unambiguous pairs against the current object bytes.
 */
export function applyWasmStreamDedup(
  objects: ParsedIndirectObject[],
  duplicateStreams: readonly { duplicateObj: number; canonicalObj: number }[],
): StreamDedupResult {
  // Every source must appear exactly once and every target must survive.
  // A complete first pass rejects chains and cycles in either report order.
  const proposed = new Map<number, number | null>();
  const targets = new Set<number>();
  for (const { duplicateObj, canonicalObj } of duplicateStreams) {
    proposed.set(duplicateObj, proposed.has(duplicateObj) ? null : canonicalObj);
    targets.add(canonicalObj);
  }
  const index = uniqueObjects(objects);
  const cache = new Map<number, Candidate | null>();
  function lookup(number: number) {
    const obj = index.get(number);
    if (!obj) return null;
    if (!cache.has(number)) cache.set(number, candidate(obj, index));
    return cache.get(number);
  }
  const remap = new Map<number, number>();
  for (const [from, to] of proposed) {
    if (to === null || targets.has(from) || proposed.has(to)) continue;
    const copy = lookup(from);
    const original = lookup(to);
    if (copy && original && identical(copy, original)) remap.set(from, to);
  }
  return applyRemap(objects, remap, index);
}
