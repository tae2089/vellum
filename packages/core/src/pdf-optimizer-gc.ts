import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { scanPdfReferences } from "./pdf-reference-scan.js";
import { sha256Bytes } from "./pdf-sha.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "./worker/binary-wasm-bridge.js";
import { analyzePdfGcWithWasm, type WasmPdfGcReport } from "./worker/binary-wasm-extra.js";

export interface StreamDedupResult {
  objects: ParsedIndirectObject[];
  deduplicatedStreamCount: number;
  remap: Map<number, number>;
}

function normalizeDictKey(dictBytes: Uint8Array): string {
  return decodeRawLatin1(dictBytes).replace(/\s+/g, " ").trim();
}

function remapIndirectRefs(bodyBytes: Uint8Array, remap: ReadonlyMap<number, number>): Uint8Array {
  if (remap.size === 0) return bodyBytes;
  const stream = splitObjectStream(bodyBytes);
  const dictSlice = stream ? bodyBytes.subarray(0, stream.dictEnd) : bodyBytes;
  const origDict = decodeRawLatin1(dictSlice);
  const parts: string[] = [];
  let offset = 0;
  for (const ref of scanPdfReferences(origDict)) {
    const target = remap.get(ref.objectNumber);
    if (target === undefined) continue;
    parts.push(origDict.slice(offset, ref.start), String(target));
    offset = ref.numberEnd;
  }
  if (offset === 0) return bodyBytes;
  parts.push(origDict.slice(offset));
  const nextDict = parts.join("");
  if (!stream) return encodeRawLatin1(nextDict);
  return concatBytes([encodeRawLatin1(nextDict), bodyBytes.subarray(stream.dictEnd)]);
}

/**
 * Deduplicates identical indirect stream objects by hashing normalized dictionary
 * metadata + raw payload with SHA-256, remapping duplicate `N 0 R` references to
 * the canonical object number, and dropping redundant stream objects (#347).
 */
export function deduplicatePdfStreams(objects: ParsedIndirectObject[]): StreamDedupResult {
  const byLength = new Map<
    number,
    Array<{ obj: ParsedIndirectObject; dictKey: string; payload: Uint8Array }>
  >();
  for (const obj of objects) {
    const stream = splitObjectStream(obj.bodyBytes);
    if (!stream) continue;
    const payload = obj.bodyBytes.subarray(stream.dataStart, stream.dataEnd);
    const dictKey = normalizeDictKey(obj.bodyBytes.subarray(0, stream.dictEnd));
    let bucket = byLength.get(payload.byteLength);
    if (!bucket) {
      bucket = [];
      byLength.set(payload.byteLength, bucket);
    }
    bucket.push({ obj, dictKey, payload });
  }

  const remap = new Map<number, number>();
  for (const bucket of byLength.values()) {
    if (bucket.length < 2) continue;
    const canonicalByKey = new Map<string, number>();
    for (const item of bucket) {
      // Hash payload directly without copying dict+payload; include normalized dictKey in map key (#446, #448).
      // Remapping replaces only the object number, never the generation.
      const compositeKey = `${item.obj.generationNumber}\n${item.dictKey}\n${bytesToHex(sha256Bytes(item.payload))}`;
      const canonical = canonicalByKey.get(compositeKey);
      if (canonical !== undefined && canonical !== item.obj.objectNumber) {
        remap.set(item.obj.objectNumber, canonical);
      } else {
        canonicalByKey.set(compositeKey, item.obj.objectNumber);
      }
    }
  }

  if (remap.size === 0) {
    return { objects, deduplicatedStreamCount: 0, remap };
  }

  const kept = objects.filter((obj) => !remap.has(obj.objectNumber));
  const remapped = kept.map((obj) => ({
    ...obj,
    bodyBytes: remapIndirectRefs(obj.bodyBytes, remap),
  }));
  return { objects: remapped, deduplicatedStreamCount: remap.size, remap };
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
 * validating that both duplicate and canonical object numbers exist in `objects`.
 */
export function applyWasmStreamDedup(
  objects: ParsedIndirectObject[],
  duplicateStreams: readonly { duplicateObj: number; canonicalObj: number }[],
): StreamDedupResult {
  const generations = new Map(objects.map((o) => [o.objectNumber, o.generationNumber]));
  const remap = new Map<number, number>();
  for (const entry of duplicateStreams) {
    if (
      entry.duplicateObj !== entry.canonicalObj &&
      generations.has(entry.duplicateObj) &&
      generations.get(entry.duplicateObj) === generations.get(entry.canonicalObj) &&
      !remap.has(entry.canonicalObj)
    ) {
      remap.set(entry.duplicateObj, entry.canonicalObj);
    }
  }
  if (remap.size === 0) {
    return { objects, deduplicatedStreamCount: 0, remap };
  }
  const kept = objects.filter((obj) => !remap.has(obj.objectNumber));
  const remapped = kept.map((obj) => ({
    ...obj,
    bodyBytes: remapIndirectRefs(obj.bodyBytes, remap),
  }));
  return { objects: remapped, deduplicatedStreamCount: remap.size, remap };
}
