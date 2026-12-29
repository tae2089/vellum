import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import {
  ZIP_MAX_ENTRY_BYTES,
  ZIP_MAX_TOTAL_BYTES,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "./office-zip.js";

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const U32_MAX = 0xffff_ffff;
const U16_MAX = 0xffff;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

export interface XmlOnlyOfficeArchive {
  xmlZipBytes: Uint8Array;
  mediaEntries: Map<string, ZipEntryMeta>;
  mediaSizes: Record<string, number>;
}

const DEFERRED_MEDIA_PREFIXES = ["ppt/media/", "word/media/", "xl/media/", "bindata/", "preview/"];

const DEFERRED_MEDIA_EXT_RE =
  /\.(?:mp4|m4v|mov|webm|ogv|ogg|oga|mp3|m4a|wav|wma|avi|png|jpe?g|gif|webp|bmp|tiff?|emf|wmf|bin)$/i;

/** Returns true when a ZIP entry holds binary media that should be loaded lazily on demand. */
export function isDeferredOfficeMediaEntry(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith(".xml") || lower.endsWith(".rels") || lower.endsWith(".vml")) return false;
  if (DEFERRED_MEDIA_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  return DEFERRED_MEDIA_EXT_RE.test(lower);
}

function safeU64(view: DataView, offset: number): number {
  const big = view.getBigUint64(offset, true);
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "ZIP64 offset/size exceeds safe integer range.");
  }
  return Number(big);
}

function findEocdOffset(tail: Uint8Array): number {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) return i;
  }
  throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid ZIP archive: EOCD record not found.");
}

async function resolveCentralDirBounds(
  source: RandomAccessSource,
): Promise<{ entryCount: number; cdOffset: number; cdSize: number }> {
  const tailLen = Math.min(source.size, 65_636);
  const tailStart = source.size - tailLen;
  const tail = await source.readSlice(tailStart, tailLen);
  const eocdRel = findEocdOffset(tail);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let entryCount = tv.getUint16(eocdRel + 10, true);
  let cdSize = tv.getUint32(eocdRel + 12, true);
  let cdOffset = tv.getUint32(eocdRel + 16, true);
  const needsZip64 = entryCount === U16_MAX || cdSize === U32_MAX || cdOffset === U32_MAX;
  if (needsZip64 || (eocdRel >= 20 && tv.getUint32(eocdRel - 20, true) === ZIP64_LOCATOR_SIG)) {
    const locRel = eocdRel - 20;
    if (locRel < 0 || tv.getUint32(locRel, true) !== ZIP64_LOCATOR_SIG) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "ZIP64 EOCD locator not found.");
    }
    const eocd64Offset = safeU64(tv, locRel + 8);
    const eocd64 = await source.readSlice(eocd64Offset, 56);
    if (eocd64.byteLength < 56) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated ZIP64 EOCD record.");
    }
    const ev = new DataView(eocd64.buffer, eocd64.byteOffset, eocd64.byteLength);
    if (ev.getUint32(0, true) !== ZIP64_EOCD_SIG) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid ZIP64 EOCD signature.");
    }
    entryCount = safeU64(ev, 32);
    cdSize = safeU64(ev, 40);
    cdOffset = safeU64(ev, 48);
  }
  return { entryCount, cdOffset, cdSize };
}

function applyZip64ExtraField(
  extra: Uint8Array,
  sizes: { compressedSize: number; uncompressedSize: number; localHeaderOffset: number },
): void {
  const ev = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let pos = 0;
  while (pos + 4 <= extra.byteLength) {
    const headerId = ev.getUint16(pos, true);
    const dataSize = ev.getUint16(pos + 2, true);
    const end = pos + 4 + dataSize;
    if (end > extra.byteLength) break;
    if (headerId === 0x0001) {
      let cur = pos + 4;
      if (sizes.uncompressedSize === U32_MAX && cur + 8 <= end) {
        sizes.uncompressedSize = safeU64(ev, cur);
        cur += 8;
      }
      if (sizes.compressedSize === U32_MAX && cur + 8 <= end) {
        sizes.compressedSize = safeU64(ev, cur);
        cur += 8;
      }
      if (sizes.localHeaderOffset === U32_MAX && cur + 8 <= end) {
        sizes.localHeaderOffset = safeU64(ev, cur);
      }
      return;
    }
    pos = end;
  }
}

/**
 * Indexes ZIP32/ZIP64 Central Directory entries from a `RandomAccessSource` by reading only the
 * tail EOCD record and the Central Directory bytes (never touching compressed payloads).
 */
export async function indexZipCentralDirectory(
  source: RandomAccessSource,
  options?: { maxEntries?: number },
): Promise<ZipEntryMeta[]> {
  if (source.size < 22) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid ZIP archive: file too small.");
  }
  const { entryCount, cdOffset, cdSize } = await resolveCentralDirBounds(source);
  if (options?.maxEntries !== undefined && entryCount > options.maxEntries) {
    throw new VellumError(
      "OFFICE_FALLBACK_LIMIT",
      `ZIP archive exceeds ${options.maxEntries} entries.`,
    );
  }
  if (cdOffset + cdSize > source.size) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid ZIP central directory bounds.");
  }
  const cd = await source.readSlice(cdOffset, cdSize);
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries: ZipEntryMeta[] = [];
  let cursor = 0;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cd.byteLength || view.getUint32(cursor, true) !== CD_SIG) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid ZIP central directory entry.");
    }
    const method = view.getUint16(cursor + 10, true);
    const sizes = {
      compressedSize: view.getUint32(cursor + 20, true),
      uncompressedSize: view.getUint32(cursor + 24, true),
      localHeaderOffset: view.getUint32(cursor + 42, true),
    };
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLen;
    const next = extraStart + extraLen + commentLen;
    if (next > cd.byteLength) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated ZIP central directory entry.");
    }
    if (extraLen > 0) applyZip64ExtraField(cd.subarray(extraStart, extraStart + extraLen), sizes);
    entries.push({
      name: textDecoder.decode(cd.subarray(nameStart, extraStart)),
      method,
      compressedSize: sizes.compressedSize,
      uncompressedSize: sizes.uncompressedSize,
      localHeaderOffset: sizes.localHeaderOffset,
    });
    cursor = next;
  }
  return entries;
}

async function readLocalPayloadOffset(
  source: RandomAccessSource,
  entry: ZipEntryMeta,
): Promise<number> {
  const lfh = await source.readSlice(entry.localHeaderOffset, 30);
  if (lfh.byteLength < 30) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Corrupt ZIP local header for "${entry.name}".`);
  }
  const view = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
  if (view.getUint32(0, true) !== LFH_SIG) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Corrupt ZIP local header for "${entry.name}".`);
  }
  return entry.localHeaderOffset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
}

async function inflateRawSlice(compressed: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "DecompressionStream is unavailable.");
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new DecompressionStream("deflate-raw");
  const reader = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  })
    .pipeThrough(stream)
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new VellumError(
          "STREAMING_MEMORY_LIMIT_EXCEEDED",
          `ZIP entry exceeds decompressed size limit (${limit} bytes).`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

/** Reads and decompresses a single ZIP entry directly from a `RandomAccessSource`. */
export async function readZipEntryFromSource(
  source: RandomAccessSource,
  entry: ZipEntryMeta,
  options?: { maxBytes?: number; budget?: ZipReadBudget },
): Promise<Uint8Array> {
  const maxBytes = options?.maxBytes ?? ZIP_MAX_ENTRY_BYTES;
  const limit = options?.budget ? Math.min(maxBytes, options.budget.remainingBytes) : maxBytes;
  if (entry.uncompressedSize > limit) {
    throw new VellumError(
      "STREAMING_MEMORY_LIMIT_EXCEEDED",
      `ZIP entry "${entry.name}" exceeds maximum allowed size (${limit} bytes).`,
    );
  }
  const dataStart = await readLocalPayloadOffset(source, entry);
  const raw = await source.readSlice(dataStart, entry.compressedSize);
  let out: Uint8Array;
  if (entry.method === METHOD_STORED) {
    if (raw.byteLength > limit) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `ZIP entry "${entry.name}" exceeds maximum allowed size (${limit} bytes).`,
      );
    }
    out = raw;
  } else if (entry.method === METHOD_DEFLATE) {
    out = await inflateRawSlice(raw, limit);
  } else {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Unsupported ZIP compression method ${entry.method} for "${entry.name}".`,
    );
  }
  if (options?.budget) options.budget.remainingBytes -= out.byteLength;
  return out;
}

interface PackItem {
  nameBytes: Uint8Array;
  method: number;
  compressed: Uint8Array;
  uncompressedSize: number;
}

function packZip32(items: readonly PackItem[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const item of items) {
    const { nameBytes, method, compressed, uncompressedSize } = item;
    const lfh = new Uint8Array(30 + nameBytes.byteLength + compressed.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, LFH_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, uncompressedSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lfh.set(nameBytes, 30);
    lfh.set(compressed, 30 + nameBytes.byteLength);
    localParts.push(lfh);
    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, CD_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compressed.byteLength, true);
    cv.setUint32(24, uncompressedSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.byteLength;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(8, items.length, true);
  ev.setUint16(10, items.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.byteLength);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

/**
 * Builds a compact ZIP32 archive holding only structural XML/text entries (raw compressed slices,
 * zero recompression) plus 0-byte placeholders for deferred media entries so parsers keep working
 * without copying 1 GB+ media payloads into WASM (#3972, #3984).
 */
export async function buildXmlOnlyOfficeArchive(
  source: RandomAccessSource,
  entries: readonly ZipEntryMeta[],
  options?: { maxEntryBytes?: number; maxTotalXmlBytes?: number },
): Promise<XmlOnlyOfficeArchive> {
  const maxEntry = options?.maxEntryBytes ?? ZIP_MAX_ENTRY_BYTES;
  const maxTotal = options?.maxTotalXmlBytes ?? ZIP_MAX_TOTAL_BYTES;
  let totalXml = 0;
  const mediaEntries = new Map<string, ZipEntryMeta>();
  const mediaSizes: Record<string, number> = {};
  const packItems: PackItem[] = [];

  for (const entry of entries) {
    if (entry.name.endsWith("/")) continue;
    if (isDeferredOfficeMediaEntry(entry.name)) {
      mediaEntries.set(entry.name.toLowerCase(), entry);
      mediaSizes[entry.name.toLowerCase()] = entry.uncompressedSize;
      packItems.push({
        nameBytes: textEncoder.encode(entry.name),
        method: METHOD_STORED,
        compressed: new Uint8Array(0),
        uncompressedSize: 0,
      });
      continue;
    }
    if (entry.uncompressedSize > maxEntry || totalXml + entry.uncompressedSize > maxTotal) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `Structural XML entry "${entry.name}" exceeds the in-memory parsing budget.`,
        { details: { sizeBytes: entry.uncompressedSize, maxDocumentBytes: maxTotal } },
      );
    }
    totalXml += entry.uncompressedSize;
    const dataStart = await readLocalPayloadOffset(source, entry);
    const compressed = await source.readSlice(dataStart, entry.compressedSize);
    packItems.push({
      nameBytes: textEncoder.encode(entry.name),
      method: entry.method,
      compressed,
      uncompressedSize: entry.uncompressedSize,
    });
  }

  return { xmlZipBytes: packZip32(packItems), mediaEntries, mediaSizes };
}
