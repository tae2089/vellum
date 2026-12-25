import { VellumError } from "./errors.js";
import { concatBytes } from "./pdf-crypto.js";
import {
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { deduplicatePdfStreams } from "./pdf-optimizer-gc.js";
import {
  compactPdfDictPreservingStrings,
  decodeLatin1Fast,
  decodeRawLatin1,
  decodeTrailerTail,
  encodeRawLatin1,
} from "./pdf-raw-latin1.js";
import type { PdfOptimizeOptions, PdfOptimizeResult } from "./types.js";

interface TrailerRefs {
  rootRef: number | null;
  infoRef: number | null;
  encryptRef: number | null;
  idArrayRaw: string | null;
  rawTrailer: string;
}

function parseTrailerRefs(pdfText: string): TrailerRefs {
  const trailerIdx = pdfText.lastIndexOf("trailer");
  const rawTrailer = trailerIdx >= 0 ? pdfText.slice(trailerIdx) : pdfText.slice(-1024);
  const parseRef = (key: string): number | null => {
    const match = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(rawTrailer);
    if (!match?.[1]) return null;
    const val = Number.parseInt(match[1], 10);
    return Number.isFinite(val) ? val : null;
  };
  const idMatch = /\/ID\s*(\[[^\]]*\])/.exec(rawTrailer);
  return {
    rootRef: parseRef("Root"),
    infoRef: parseRef("Info"),
    encryptRef: parseRef("Encrypt"),
    idArrayRaw: idMatch?.[1] ?? null,
    rawTrailer,
  };
}

function collectObjectRefs(bodyBytes: Uint8Array): number[] {
  const stream = splitObjectStream(bodyBytes);
  const searchable = stream ? bodyBytes.subarray(0, stream.dictEnd) : bodyBytes;
  const text = decodeRawLatin1(searchable);
  const refs: number[] = [];
  const regex = /(\d+)\s+\d+\s+R\b/g;
  let match = regex.exec(text);
  while (match !== null) {
    const objNum = Number.parseInt(match[1] ?? "", 10);
    if (Number.isFinite(objNum) && objNum > 0) {
      refs.push(objNum);
    }
    match = regex.exec(text);
  }
  return refs;
}

function findReachableObjects(
  objectMap: Map<number, ParsedIndirectObject>,
  roots: number[],
): Set<number> {
  const visited = new Set<number>();
  const queue: number[] = [...roots];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || visited.has(current)) continue;
    const entry = objectMap.get(current);
    if (!entry) continue;
    visited.add(current);
    for (const ref of collectObjectRefs(entry.bodyBytes)) {
      if (!visited.has(ref) && objectMap.has(ref)) {
        queue.push(ref);
      }
    }
  }
  return visited;
}

function compactObjectBody(bodyBytes: Uint8Array, preserveBodyRaw: boolean): Uint8Array {
  if (preserveBodyRaw) return bodyBytes;
  const stream = splitObjectStream(bodyBytes);
  if (!stream) {
    const compacted = compactPdfDictPreservingStrings(decodeRawLatin1(bodyBytes));
    return encodeRawLatin1(compacted);
  }
  const dictText = compactPdfDictPreservingStrings(
    decodeRawLatin1(bodyBytes.subarray(0, stream.dictEnd)),
  );
  const payload = bodyBytes.subarray(stream.dataStart, stream.dataEnd);
  return concatBytes([
    encodeRawLatin1(`${dictText}\nstream\n`),
    payload,
    encodeRawLatin1("\nendstream"),
  ]);
}

function extractHeader(pdfText: string): string {
  const match = /^(%PDF-\d\.\d)/.exec(pdfText);
  return match?.[1] ?? "%PDF-1.7";
}

function formatXrefEntry(offset: number, generation: number, inUse: boolean): string {
  const offStr = String(offset).padStart(10, "0");
  const genStr = String(generation).padStart(5, "0");
  return `${offStr} ${genStr} ${inUse ? "n" : "f"} \n`;
}

function buildTrailerDict(size: number, trailerRefs: TrailerRefs): string {
  const entries = [`/Size ${size}`];
  if (trailerRefs.rootRef !== null) entries.push(`/Root ${trailerRefs.rootRef} 0 R`);
  if (trailerRefs.infoRef !== null) entries.push(`/Info ${trailerRefs.infoRef} 0 R`);
  if (trailerRefs.encryptRef !== null) entries.push(`/Encrypt ${trailerRefs.encryptRef} 0 R`);
  if (trailerRefs.idArrayRaw !== null) entries.push(`/ID ${trailerRefs.idArrayRaw}`);
  return `trailer\n<< ${entries.join(" ")} >>\n`;
}

function buildLinearizedHeader(objNum: number, fileLengthPlaceholder: number): Uint8Array {
  const lenField = String(fileLengthPlaceholder).padStart(10, "0");
  const dict = `${objNum} 0 obj\n<< /Linearized 1 /L ${lenField} /N 1 /T 0000000000 >>\nendobj\n`;
  return encodeRawLatin1(dict);
}

function assembleOptimizedPdf(
  header: string,
  kept: ParsedIndirectObject[],
  trailerRefs: TrailerRefs,
  linearize: boolean,
  preserveBodyRaw: boolean,
): Uint8Array {
  const chunks: Uint8Array[] = [encodeRawLatin1(`${header}\n%\xE2\xE3\xCF\xD3\n`)];
  let offset = chunks[0]?.byteLength ?? 0;

  const offsets = new Map<number, { offset: number; gen: number }>();
  const maxObjNum = kept.reduce((max, o) => Math.max(max, o.objectNumber), 0);

  let linObjNum: number | null = null;
  let linOffset = -1;
  let linChunkIndex = -1;
  if (linearize) {
    linObjNum = maxObjNum + 1;
    linOffset = offset;
    linChunkIndex = chunks.length;
    const linChunk = buildLinearizedHeader(linObjNum, 0);
    chunks.push(linChunk);
    offsets.set(linObjNum, { offset, gen: 0 });
    offset += linChunk.byteLength;
  }

  for (const obj of kept) {
    const compacted = compactObjectBody(obj.bodyBytes, preserveBodyRaw);
    const prefix = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n`);
    const suffix = encodeRawLatin1("\nendobj\n");
    offsets.set(obj.objectNumber, { offset, gen: obj.generationNumber });
    chunks.push(prefix, compacted, suffix);
    offset += prefix.byteLength + compacted.byteLength + suffix.byteLength;
  }

  const totalSize = (linObjNum ?? maxObjNum) + 1;
  const xrefOffset = offset;
  let xref = `xref\n0 ${totalSize}\n${formatXrefEntry(0, 65535, false)}`;
  for (let i = 1; i < totalSize; i++) {
    const entry = offsets.get(i);
    xref += entry
      ? formatXrefEntry(entry.offset, entry.gen, true)
      : formatXrefEntry(0, 65535, false);
  }
  const trailer = buildTrailerDict(totalSize, trailerRefs);
  const eof = `${xref}${trailer}startxref\n${xrefOffset}\n%%EOF\n`;
  const eofChunk = encodeRawLatin1(eof);
  chunks.push(eofChunk);
  const totalBytes = offset + eofChunk.byteLength;

  if (linObjNum !== null && linChunkIndex >= 0 && linOffset >= 0) {
    chunks[linChunkIndex] = buildLinearizedHeader(linObjNum, totalBytes);
  }

  return concatBytes(chunks);
}

/**
 * Optimizes PDF bytes by pruning unreachable indirect objects, stripping redundant
 * comments/whitespace outside streams, rebuilding a clean xref table, and optionally
 * prepending a `/Linearized 1` Fast Web View header dictionary.
 */
export function optimizePdfBytes(
  pdfBytes: Uint8Array,
  options?: PdfOptimizeOptions,
): PdfOptimizeResult {
  const originalSize = pdfBytes.byteLength;
  if (originalSize === 0) {
    return {
      bytes: pdfBytes,
      originalSize: 0,
      optimizedSize: 0,
      removedObjectCount: 0,
      linearized: false,
    };
  }

  const headerText = decodeLatin1Fast(pdfBytes.subarray(0, 64));
  const trailerRefs = parseTrailerRefs(decodeTrailerTail(pdfBytes));
  const isEncrypted = trailerRefs.encryptRef !== null;
  if (isEncrypted && trailerRefs.idArrayRaw === null) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot safely optimize encrypted PDF without trailer /ID.",
    );
  }
  const parsed = parseIndirectObjects(pdfBytes);
  if (parsed.length === 0 || trailerRefs.rootRef === null) {
    return {
      bytes: pdfBytes,
      originalSize,
      optimizedSize: originalSize,
      removedObjectCount: 0,
      linearized: false,
    };
  }

  const objectMap = new Map<number, ParsedIndirectObject>();
  for (const obj of parsed) {
    objectMap.set(obj.objectNumber, obj);
  }

  const removeUnused = options?.removeUnusedObjects !== false;
  let kept = parsed;
  if (removeUnused) {
    const roots = [trailerRefs.rootRef];
    if (trailerRefs.infoRef !== null) roots.push(trailerRefs.infoRef);
    if (trailerRefs.encryptRef !== null) roots.push(trailerRefs.encryptRef);
    const reachable = findReachableObjects(objectMap, roots);
    if (reachable.size > 0) {
      kept = parsed.filter((obj) => reachable.has(obj.objectNumber));
    }
  }
  const removedObjectCount = parsed.length - kept.length;
  let deduplicatedStreamCount = 0;
  // Encrypted PDFs bind per-object keys to object numbers; skip stream dedup and keep bodies raw (#397).
  if (!isEncrypted && options?.deduplicateStreams !== false) {
    const dedup = deduplicatePdfStreams(kept);
    kept = dedup.objects;
    deduplicatedStreamCount = dedup.deduplicatedStreamCount;
  }

  const linearize = options?.linearize === true;
  const optimizedBytes = assembleOptimizedPdf(
    extractHeader(headerText),
    kept,
    trailerRefs,
    linearize,
    isEncrypted,
  );

  return {
    bytes: optimizedBytes,
    originalSize,
    optimizedSize: optimizedBytes.byteLength,
    removedObjectCount,
    deduplicatedStreamCount,
    linearized: linearize,
  };
}
