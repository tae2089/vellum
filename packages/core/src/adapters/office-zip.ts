import { VellumError } from "../errors.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "../worker/binary-wasm-bridge.js";
import { inflateRawWithWasm } from "../worker/binary-wasm-extra.js";

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

export const ZIP_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const ZIP_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

export interface ZipReadBudget {
  remainingBytes: number;
}

/** Creates a shared total-decompression byte budget across all entries in a single ZIP archive. (#521) */
export function createZipReadBudget(maxTotalBytes = ZIP_MAX_TOTAL_BYTES): ZipReadBudget {
  return { remainingBytes: maxTotalBytes };
}

const textDecoder = new TextDecoder("utf-8");

export interface ZipEntryMeta {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function findEocdOffset(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.length - 65557);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      return i;
    }
  }
  throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid ZIP archive: EOCD record not found.");
}

export function isZipBuffer(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06)
  );
}

export function listZipEntries(bytes: Uint8Array): ZipEntryMeta[] {
  const eocdOffset = findEocdOffset(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cursor = view.getUint32(eocdOffset + 16, true);
  const entries: ZipEntryMeta[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== CD_SIGNATURE) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid ZIP central directory entry.");
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const nameStart = cursor + 46;
    const name = textDecoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    cursor = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

function tryInflateRawWithWasm(
  compressed: Uint8Array,
  limit: number,
  budget?: ZipReadBudget,
): Uint8Array | null {
  if (compressed.byteLength < DEFAULT_BINARY_WASM_THRESHOLD_BYTES || limit <= 0) {
    return null;
  }
  try {
    const wasmOut = inflateRawWithWasm(compressed, limit);
    if (wasmOut === null) return null;
    if (budget) budget.remainingBytes -= wasmOut.byteLength;
    return wasmOut;
  } catch {
    return null;
  }
}

async function inflateRaw(
  compressed: Uint8Array,
  maxBytes: number,
  budget?: ZipReadBudget,
): Promise<Uint8Array> {
  const limit = budget ? Math.min(maxBytes, budget.remainingBytes) : maxBytes;
  const wasmOut = tryInflateRawWithWasm(compressed, limit, budget);
  if (wasmOut !== null) return wasmOut;
  if (typeof DecompressionStream === "undefined") {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "DecompressionStream is unavailable in this runtime for deflate ZIP entries.",
    );
  }
  const isShared =
    typeof SharedArrayBuffer !== "undefined" && compressed.buffer instanceof SharedArrayBuffer;
  const chunkView: Uint8Array<ArrayBuffer> =
    !isShared && compressed.buffer instanceof ArrayBuffer
      ? (compressed as Uint8Array<ArrayBuffer>)
      : (() => {
          const copy = new Uint8Array(compressed.byteLength);
          copy.set(compressed);
          return copy;
        })();
  try {
    const stream = new DecompressionStream("deflate-raw");
    const readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(chunkView);
        controller.close();
      },
    }).pipeThrough(stream);

    const reader = readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          `ZIP entry exceeds maximum decompressed size limit (${limit} bytes).`,
        );
      }
      chunks.push(value);
    }
    if (budget) budget.remainingBytes -= total;
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch (error) {
    if (error instanceof VellumError) throw error;
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Corrupt deflate stream in ZIP entry.", {
      cause: error,
    });
  }
}

export async function readZipEntryBytes(
  bytes: Uint8Array,
  entry: ZipEntryMeta,
  options?: { maxBytes?: number; budget?: ZipReadBudget },
): Promise<Uint8Array> {
  const maxBytes = options?.maxBytes ?? ZIP_MAX_ENTRY_BYTES;
  const budget = options?.budget;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = entry.localHeaderOffset;
  if (offset + 30 > bytes.length || view.getUint32(offset, true) !== LFH_SIGNATURE) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Corrupt ZIP local header for "${entry.name}".`);
  }
  const nameLen = view.getUint16(offset + 26, true);
  const extraLen = view.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  const raw = bytes.subarray(dataStart, dataStart + entry.compressedSize);

  if (entry.method === METHOD_STORED) {
    const limit = budget ? Math.min(maxBytes, budget.remainingBytes) : maxBytes;
    if (raw.byteLength > limit) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `ZIP entry exceeds maximum decompressed size limit (${limit} bytes).`,
      );
    }
    if (budget) budget.remainingBytes -= raw.byteLength;
    return raw;
  }
  if (entry.method === METHOD_DEFLATE) {
    return inflateRaw(raw, maxBytes, budget);
  }
  throw new VellumError(
    "DOCUMENT_OPEN_FAILED",
    `Unsupported ZIP compression method ${entry.method} for "${entry.name}".`,
  );
}

export async function readZipEntryText(
  bytes: Uint8Array,
  entry: ZipEntryMeta,
  options?: { maxBytes?: number; budget?: ZipReadBudget },
): Promise<string> {
  const data = await readZipEntryBytes(bytes, entry, options);
  return textDecoder.decode(data);
}
