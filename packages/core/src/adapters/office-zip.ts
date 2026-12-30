import { VellumError } from "../errors.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "../worker/binary-wasm-bridge.js";
import { inflateRawWithWasm } from "../worker/binary-wasm-extra.js";
import { normalizeOfficeXmlPrefixes } from "./office-xml-normalize.js";

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

export const ZIP_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const ZIP_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

export interface ZipReadBudget {
  remainingBytes: number;
  useFallbackLimits?: boolean;
}

/** Creates a shared total-decompression byte budget across all entries in a single ZIP archive. (#521) */
export function createZipReadBudget(maxTotalBytes = ZIP_MAX_TOTAL_BYTES): ZipReadBudget {
  return { remainingBytes: maxTotalBytes };
}

const textDecoder = new TextDecoder("utf-8");
const utf16LeDecoder = new TextDecoder("utf-16le");
const utf16BeDecoder = new TextDecoder("utf-16be");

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

export function listZipEntries(bytes: Uint8Array, maxEntries?: number): ZipEntryMeta[] {
  const eocdOffset = findEocdOffset(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  if (maxEntries !== undefined && entryCount > maxEntries) {
    throw new VellumError(
      "OFFICE_FALLBACK_LIMIT",
      `Office fallback exceeds ${maxEntries} entries.`,
    );
  }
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

function entryLimitError(limit: number, budget?: ZipReadBudget) {
  return new VellumError(
    budget?.useFallbackLimits ? "OFFICE_FALLBACK_LIMIT" : "DOCUMENT_OPEN_FAILED",
    `ZIP entry exceeds maximum decompressed size limit (${limit} bytes).`,
    { details: { reason: "zip_entry_limit" } },
  );
}

function tryInflateRawWithWasm(compressed: Uint8Array, limit: number): Uint8Array | null {
  if (compressed.byteLength < DEFAULT_BINARY_WASM_THRESHOLD_BYTES || limit <= 0) {
    return null;
  }
  try {
    return inflateRawWithWasm(compressed, limit);
  } catch {
    return null;
  }
}

async function collectInflatedBytes(
  readable: ReadableStream<Uint8Array>,
  limit: number,
  budget?: ZipReadBudget,
): Promise<Uint8Array> {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    // Concurrent DOCX/XLSX reads must charge the shared fallback budget as chunks arrive.
    if (total > limit || (budget?.useFallbackLimits && value.byteLength > budget.remainingBytes)) {
      await reader.cancel().catch(() => {});
      throw entryLimitError(limit, budget);
    }
    if (budget?.useFallbackLimits) budget.remainingBytes -= value.byteLength;
    chunks.push(value);
  }
  if (budget && !budget.useFallbackLimits) budget.remainingBytes -= total;
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function inflateRaw(
  compressed: Uint8Array,
  maxBytes: number,
  budget?: ZipReadBudget,
): Promise<Uint8Array> {
  const limit = budget ? Math.min(maxBytes, budget.remainingBytes) : maxBytes;
  const wasmOut = tryInflateRawWithWasm(compressed, limit);
  if (wasmOut !== null) {
    if (budget?.useFallbackLimits && wasmOut.byteLength > limit)
      throw entryLimitError(limit, budget);
    if (budget) budget.remainingBytes -= wasmOut.byteLength;
    return wasmOut;
  }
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

    return await collectInflatedBytes(readable, limit, budget);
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
      throw entryLimitError(limit, budget);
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

// CDATA is ordinary text to OOXML readers. Escape it once so it cannot create XML markup
// or impersonate an existing entity when read by specialized part parsers.
function normalizeOfficeCdata(xml: string): string {
  const chunks: string[] = [];
  const special = /<!--|<\?|<!DOCTYPE\b|<!\[CDATA\[/g;
  let cursor = 0;
  for (let mark = special.exec(xml); mark; mark = special.exec(xml)) {
    const opener = mark[0];
    if (opener === "<!DOCTYPE") return xml; // OPC does not use DTDs. Leave non-OPC declarations alone.
    const cdata = opener === "<![CDATA[";
    const terminal = cdata ? "]]>" : opener === "<!--" ? "-->" : "?>";
    const contentStart = special.lastIndex;
    const end = xml.indexOf(terminal, contentStart);
    if (end < 0) break;
    special.lastIndex = end + terminal.length;
    if (!cdata) continue;
    chunks.push(
      xml.slice(cursor, mark.index),
      xml
        .slice(contentStart, end)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;"),
    );
    cursor = special.lastIndex;
  }
  return chunks.length ? chunks.join("") + xml.slice(cursor) : xml;
}

/**
 * The byte order mark decides. XML without one still begins with `<`, so a zero byte beside it
 * gives the byte order of UTF-16 (XML 1.0, appendix F).
 */
function officeDecoder(data: Uint8Array, isXml: boolean): TextDecoder {
  const [first, second] = data;
  if (first === 0xff && second === 0xfe) return utf16LeDecoder;
  if (first === 0xfe && second === 0xff) return utf16BeDecoder;
  if (isXml && first === 0x3c && second === 0) return utf16LeDecoder;
  if (isXml && first === 0 && second === 0x3c) return utf16BeDecoder;
  return textDecoder;
}

/** Gives Office XML the usual prefixes and plain text, whatever program wrote it. */
export function normalizeOfficeXml(text: string): string {
  const xml = text.includes("<![CDATA[") ? normalizeOfficeCdata(text) : text;
  return normalizeOfficeXmlPrefixes(xml);
}

export async function readZipEntryText(
  bytes: Uint8Array,
  entry: ZipEntryMeta,
  options?: { maxBytes?: number; budget?: ZipReadBudget },
): Promise<string> {
  const data = await readZipEntryBytes(bytes, entry, options);
  // OPC XML may be UTF-16. ZIP entry names are decoded separately as UTF-8.
  const isXml = /\.(?:xml|rels|vml)$/i.test(entry.name);
  const text = officeDecoder(data, isXml).decode(data);
  if (!isXml) return text;
  return normalizeOfficeXml(text);
}
