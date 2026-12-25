import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { sha256Bytes } from "./pdf-sha.js";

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
  const nextDict = origDict.replace(
    /(\d+)(\s+\d+\s+R)\b/g,
    (full, numStr: string, rest: string) => {
      const num = Number.parseInt(numStr, 10);
      const target = remap.get(num);
      return target !== undefined ? `${target}${rest}` : full;
    },
  );
  if (nextDict === origDict) return bodyBytes;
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
      const compositeKey = `${item.dictKey}\n${bytesToHex(sha256Bytes(item.payload))}`;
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
