import { isZipBuffer, listZipEntries } from "./adapters/office-zip.js";
import { extractFileName, resolveDocumentSource, resolveMimeType } from "./document-loader.js";
import { readDocumentResponse, throwSizeLimitExceeded } from "./document-response.js";
import {
  checkLocalRead,
  LOCAL_CHUNK_STREAM_THRESHOLD_BYTES,
  readLocalBuffer,
} from "./local-file-chunk-reader.js";
import {
  createBlobRandomAccessSource,
  createBytesRandomAccessSource,
  createRangeRandomAccessSource,
  RANDOM_ACCESS_HEADER_BYTES,
  resolveDocumentSizeBudgets,
} from "./random-access-source.js";
import { matchesContentRange } from "./range-chunk-helpers.js";
import { downloadHeaders, matchesVersion, probeRange, rangeHeaders } from "./range-version.js";
import type { DocumentSource, LoadDocumentOptions, LoadedDocumentSource } from "./types.js";

const DEFAULT_RANGE_CHUNK_SIZE = 512 * 1024;
const OFFICE_MIME_BY_ENTRY = new Map([
  ["word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [
    "ppt/presentation.xml",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
]);

/** Sniffs OOXML MIME type from a 64 KiB prefix slice by walking Local File Headers. */
export function sniffOfficeMimeFromPrefix(bytes: Uint8Array): string {
  if (!isZipBuffer(bytes)) return "";
  try {
    for (const entry of listZipEntries(bytes)) {
      const mime = OFFICE_MIME_BY_ENTRY.get(entry.name);
      if (mime) return mime;
    }
  } catch {
    // Prefix-only slice lacks EOCD; fall through to LFH scan.
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  for (let pos = 0; pos + 30 <= bytes.byteLength && view.getUint32(pos, true) === 0x04034b50; ) {
    const nameEnd = pos + 30 + view.getUint16(pos + 26, true);
    if (nameEnd > bytes.byteLength) break;
    const mime = OFFICE_MIME_BY_ENTRY.get(decoder.decode(bytes.subarray(pos + 30, nameEnd)));
    if (mime) return mime;
    const next = nameEnd + view.getUint16(pos + 28, true) + view.getUint32(pos + 18, true);
    if (next <= pos || next > bytes.byteLength) break;
    pos = next;
  }
  return "";
}

function resolvePrefixMime(rawMime: string | null | undefined, headerBytes: Uint8Array): string {
  const base = resolveMimeType(rawMime, headerBytes);
  if (base && base !== "application/octet-stream" && base !== "binary/octet-stream") return base;
  return sniffOfficeMimeFromPrefix(headerBytes) || base;
}

function buildInit(options?: LoadDocumentOptions): RequestInit {
  const init: RequestInit = {};
  if (options?.headers) init.headers = downloadHeaders(options.headers);
  if (options?.credentials) init.credentials = options.credentials;
  if (options?.signal) init.signal = options.signal;
  return init;
}

async function tryRangeHeaderSource(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
): Promise<LoadedDocumentSource | null> {
  if (options?.enableRangeStreaming === false) return null;
  const chunkSize = Math.floor(options?.rangeChunkSize ?? DEFAULT_RANGE_CHUNK_SIZE);
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) return null;
  const head = await probeRange(fetch, urlStr, buildInit(options));
  if (!head) return null;
  const { streamingMaxBytes } = resolveDocumentSizeBudgets(options);
  if (head.totalSize > streamingMaxBytes) throwSizeLimitExceeded(head.totalSize, streamingMaxBytes);
  if (!head.version || head.totalSize <= LOCAL_CHUNK_STREAM_THRESHOLD_BYTES) return null;
  const end = Math.min(RANDOM_ACCESS_HEADER_BYTES, head.totalSize) - 1;
  const init = buildInit(options);
  const res = await fetch(urlStr, {
    ...init,
    headers: { ...init.headers, ...rangeHeaders(head.version, 0, end) },
  });
  if (res.status !== 206 || !matchesVersion(res.headers, head.version)) {
    void res.body?.cancel?.().catch(() => {});
    return null;
  }
  const headerBytes = await readDocumentResponse(res, end + 1, { maxRangeBytes: end + 1 });
  if (
    !matchesContentRange(
      res.headers.get("content-range"),
      0,
      end,
      head.totalSize,
      headerBytes.byteLength,
    )
  ) {
    return null;
  }
  return {
    bytes: headerBytes,
    totalSize: head.totalSize,
    randomAccess: createRangeRandomAccessSource({
      url: urlStr,
      size: head.totalSize,
      headerBytes,
      version: head.version,
      chunkSize,
      headers: options?.headers,
      credentials: options?.credentials,
    }),
    fileName: extractFileName(
      urlStr,
      res.headers.get("content-disposition"),
      head.contentDisposition,
    ),
    mimeType: resolvePrefixMime(head.contentType, headerBytes),
    transferable: true,
  };
}

async function resolveLocalBlobSource(
  source: Blob,
  options?: LoadDocumentOptions,
): Promise<LoadedDocumentSource> {
  const { inMemoryMaxBytes, streamingMaxBytes } = resolveDocumentSizeBudgets(options);
  if (source.size > streamingMaxBytes) throwSizeLimitExceeded(source.size, streamingMaxBytes);
  const fileName = typeof File !== "undefined" && source instanceof File ? source.name : "document";
  checkLocalRead(options?.signal);
  if (source.size <= LOCAL_CHUNK_STREAM_THRESHOLD_BYTES) {
    const bytes = new Uint8Array(await readLocalBuffer(source, options?.signal));
    checkLocalRead(options?.signal);
    if (bytes.byteLength > inMemoryMaxBytes) {
      throwSizeLimitExceeded(bytes.byteLength, inMemoryMaxBytes);
    }
    return {
      bytes,
      totalSize: bytes.byteLength,
      randomAccess: createBytesRandomAccessSource(bytes),
      fileName,
      mimeType: resolvePrefixMime(source.type, bytes),
      transferable: true,
    };
  }
  const headerLen = Math.min(source.size, RANDOM_ACCESS_HEADER_BYTES);
  const headerBytes = new Uint8Array(
    await readLocalBuffer(source.slice(0, headerLen), options?.signal),
  );
  checkLocalRead(options?.signal);
  return {
    bytes: headerBytes,
    totalSize: source.size,
    randomAccess: createBlobRandomAccessSource(source, headerBytes),
    fileName,
    mimeType: resolvePrefixMime(source.type, headerBytes),
    transferable: true,
  };
}

/**
 * Resolves a `DocumentSource` without reading multi-GB files into RAM up front (#3971, #3980).
 * Large `Blob`/`File` and HTTP `206 Range` resources return a 64 KiB header prefix alongside a
 * `RandomAccessSource`; smaller inputs delegate to `resolveDocumentSource` unchanged.
 */
export async function resolveRandomAccessDocumentSource(
  source: DocumentSource,
  options?: LoadDocumentOptions,
): Promise<LoadedDocumentSource> {
  if (source instanceof Blob) return resolveLocalBlobSource(source, options);
  if (typeof source === "string" || source instanceof URL) {
    const ranged = await tryRangeHeaderSource(source.toString(), options);
    if (ranged) return ranged;
  }
  return resolveDocumentSource(source, options);
}
