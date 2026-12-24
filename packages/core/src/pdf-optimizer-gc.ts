import { bytesToHex, concatBytes } from "./pdf-crypto.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { sha256Bytes } from "./pdf-sha.js";

const latin1Decoder = new TextDecoder("latin1");
const asciiEncoder = new TextEncoder();

export interface StreamDedupResult {
  objects: ParsedIndirectObject[];
  deduplicatedStreamCount: number;
  remap: Map<number, number>;
}

function normalizeDictKey(dictBytes: Uint8Array): string {
  return latin1Decoder.decode(dictBytes).replace(/\s+/g, " ").trim();
}

function remapIndirectRefs(bodyBytes: Uint8Array, remap: ReadonlyMap<number, number>): Uint8Array {
  if (remap.size === 0) return bodyBytes;
  const stream = splitObjectStream(bodyBytes);
  const dictSlice = stream ? bodyBytes.subarray(0, stream.dictEnd) : bodyBytes;
  const origDict = latin1Decoder.decode(dictSlice);
  const nextDict = origDict.replace(
    /(\d+)(\s+\d+\s+R)\b/g,
    (full, numStr: string, rest: string) => {
      const num = Number.parseInt(numStr, 10);
      const target = remap.get(num);
      return target !== undefined ? `${target}${rest}` : full;
    },
  );
  if (nextDict === origDict) return bodyBytes;
  if (!stream) return asciiEncoder.encode(nextDict);
  return concatBytes([asciiEncoder.encode(nextDict), bodyBytes.subarray(stream.dictEnd)]);
}

/**
 * Deduplicates identical indirect stream objects by hashing normalized dictionary
 * metadata + raw payload with SHA-256, remapping duplicate `N 0 R` references to
 * the canonical object number, and dropping redundant stream objects (#347).
 */
export function deduplicatePdfStreams(objects: ParsedIndirectObject[]): StreamDedupResult {
  const canonicalByHash = new Map<string, number>();
  const remap = new Map<number, number>();
  const kept: ParsedIndirectObject[] = [];

  for (const obj of objects) {
    const stream = splitObjectStream(obj.bodyBytes);
    if (!stream) {
      kept.push(obj);
      continue;
    }
    const dictKey = normalizeDictKey(obj.bodyBytes.subarray(0, stream.dictEnd));
    const payload = obj.bodyBytes.subarray(stream.dataStart, stream.dataEnd);
    const digest = bytesToHex(
      sha256Bytes(concatBytes([asciiEncoder.encode(`${dictKey}\n`), payload])),
    );
    const canonical = canonicalByHash.get(digest);
    if (canonical !== undefined && canonical !== obj.objectNumber) {
      remap.set(obj.objectNumber, canonical);
      continue;
    }
    canonicalByHash.set(digest, obj.objectNumber);
    kept.push(obj);
  }

  if (remap.size === 0) {
    return { objects, deduplicatedStreamCount: 0, remap };
  }

  const remapped = kept.map((obj) => ({
    ...obj,
    bodyBytes: remapIndirectRefs(obj.bodyBytes, remap),
  }));
  return { objects: remapped, deduplicatedStreamCount: remap.size, remap };
}
