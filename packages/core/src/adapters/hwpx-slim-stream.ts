import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import { ZIP_MAX_ENTRY_BYTES, ZIP_MAX_TOTAL_BYTES, type ZipEntryMeta } from "./office-zip.js";
import { indexZipCentralDirectory, readZipEntryFromSource } from "./office-zip-stream.js";

const LFH_SIG = 0x04034b50;
const CD_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const METHOD_STORED = 0;
const HWPX_SLIM_MEDIA_BUDGET_BYTES = 64 * 1024 * 1024;
const HWPX_SLIM_MEDIA_ENTRY_LIMIT_BYTES = 32 * 1024 * 1024;
const textEncoder = new TextEncoder();

/** Valid 67-byte 1×1 transparent PNG stub substituted for oversized HWPX BinData/Preview media. */
const STUB_PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function isHwpxMediaEntry(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("bindata/") || lower.startsWith("preview/");
}

interface PackPart {
  nameBytes: Uint8Array;
  method: number;
  compressed: Uint8Array;
  uncompressedSize: number;
}

function packZip32(parts: readonly PackPart[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const part of parts) {
    const lfh = new Uint8Array(30 + part.nameBytes.byteLength + part.compressed.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, LFH_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, part.method, true);
    lv.setUint32(18, part.compressed.byteLength, true);
    lv.setUint32(22, part.uncompressedSize, true);
    lv.setUint16(26, part.nameBytes.byteLength, true);
    lfh.set(part.nameBytes, 30);
    lfh.set(part.compressed, 30 + part.nameBytes.byteLength);
    localParts.push(lfh);
    const cd = new Uint8Array(46 + part.nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, CD_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, part.method, true);
    cv.setUint32(20, part.compressed.byteLength, true);
    cv.setUint32(24, part.uncompressedSize, true);
    cv.setUint16(28, part.nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(part.nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.byteLength;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(8, parts.length, true);
  ev.setUint16(10, parts.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.byteLength);
  let pos = 0;
  for (const buf of [...localParts, ...cdParts, eocd]) {
    out.set(buf, pos);
    pos += buf.byteLength;
  }
  return out;
}

async function readRawCompressedSlice(
  source: RandomAccessSource,
  entry: ZipEntryMeta,
): Promise<Uint8Array> {
  const lfh = await source.readSlice(entry.localHeaderOffset, 30);
  if (lfh.byteLength < 30) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Corrupt ZIP local header for "${entry.name}".`);
  }
  const view = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
  if (view.getUint32(0, true) !== LFH_SIG) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Corrupt ZIP local header for "${entry.name}".`);
  }
  const dataStart =
    entry.localHeaderOffset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
  return source.readSlice(dataStart, entry.compressedSize);
}

/**
 * Rebuilds a compact HWPX archive from a streaming `RandomAccessSource`, keeping structural XML
 * entries and `BinData/*` / `Preview/*` up to `64 MiB` total while substituting oversized media
 * entries with a 1×1 transparent PNG stub and emitting a warning (#3972, #3985).
 */
export async function buildSlimHwpxArchive(
  source: RandomAccessSource,
): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const entries = await indexZipCentralDirectory(source);
  const parts: PackPart[] = [];
  const warnings: string[] = [];
  let totalXml = 0;
  let totalMedia = 0;

  for (const entry of entries) {
    if (entry.name.endsWith("/")) continue;
    const nameBytes = textEncoder.encode(entry.name);
    if (isHwpxMediaEntry(entry.name)) {
      const fits =
        entry.uncompressedSize <= HWPX_SLIM_MEDIA_ENTRY_LIMIT_BYTES &&
        totalMedia + entry.uncompressedSize <= HWPX_SLIM_MEDIA_BUDGET_BYTES;
      if (!fits) {
        warnings.push(`Skipped oversized HWPX media entry: ${entry.name}`);
        parts.push({
          nameBytes,
          method: METHOD_STORED,
          compressed: STUB_PNG_1X1,
          uncompressedSize: STUB_PNG_1X1.byteLength,
        });
        continue;
      }
      totalMedia += entry.uncompressedSize;
      const compressed = await readRawCompressedSlice(source, entry);
      parts.push({
        nameBytes,
        method: entry.method,
        compressed,
        uncompressedSize: entry.uncompressedSize,
      });
      continue;
    }
    if (
      entry.uncompressedSize > ZIP_MAX_ENTRY_BYTES ||
      totalXml + entry.uncompressedSize > ZIP_MAX_TOTAL_BYTES
    ) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `Structural HWPX entry "${entry.name}" exceeds the in-memory parsing budget.`,
        { details: { sizeBytes: entry.uncompressedSize, maxDocumentBytes: ZIP_MAX_TOTAL_BYTES } },
      );
    }
    totalXml += entry.uncompressedSize;
    const data = await readZipEntryFromSource(source, entry, { maxBytes: ZIP_MAX_ENTRY_BYTES });
    parts.push({
      nameBytes,
      method: METHOD_STORED,
      compressed: data,
      uncompressedSize: data.byteLength,
    });
  }

  return { bytes: packZip32(parts), warnings };
}
