import { isZipBuffer, listZipEntries } from "./adapters/office-zip.js";
import { VellumError } from "./errors.js";
import {
  checkLocalRead,
  LOCAL_CHUNK_STREAM_THRESHOLD_BYTES,
  readBlobInChunks,
  readLocalBuffer,
} from "./local-file-chunk-reader.js";
import type { DocumentSource, LoadDocumentOptions, LoadedDocumentSource } from "./types.js";
import { redactUrlForError } from "./url-policy.js";

const DEFAULT_RANGE_CHUNK_SIZE = 512 * 1024;
const DEFAULT_RANGE_CONCURRENCY = 4;
export const DEFAULT_MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function resolveMaxDocumentBytes(options?: LoadDocumentOptions): number {
  const raw = options?.maxDocumentBytes;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return DEFAULT_MAX_DOCUMENT_BYTES;
}

export function throwSizeLimitExceeded(actualOrDeclared: number, maxBytes: number): never {
  throw new VellumError(
    "FETCH_FAILED",
    `Document size (${actualOrDeclared} bytes) exceeds maximum allowed (${maxBytes} bytes).`,
    { details: { sizeBytes: actualOrDeclared, maxDocumentBytes: maxBytes } },
  );
}
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

function sniffOfficeMimeType(bytes: Uint8Array): string {
  if (!isZipBuffer(bytes)) return "";
  try {
    const entries = listZipEntries(bytes);
    for (const entry of entries) {
      if (entry.name === "word/document.xml") return DOCX_MIME;
      if (entry.name === "xl/workbook.xml") return XLSX_MIME;
      if (entry.name === "ppt/presentation.xml") return PPTX_MIME;
    }
  } catch {
    return "";
  }
  return "";
}

function isValidContentRange(
  header: string | null,
  expectedStart: number,
  expectedTotal: number,
  chunkLength: number,
): boolean {
  if (!header) return false;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const totalStr = match[3];
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  if (start !== expectedStart || end < start || end >= expectedTotal) return false;
  if (totalStr !== "*" && Number(totalStr) !== expectedTotal) return false;
  return chunkLength === end - start + 1 && chunkLength <= expectedTotal - expectedStart;
}

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extractContentDispositionFilename(header?: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\s]+)/i.exec(header);
  if (star?.[1]) return safeDecodeSegment(star[1].replace(/^["']|["']$/g, ""));
  const quoted = /filename\s*=\s*"([^"]+)"/i.exec(header);
  if (quoted?.[1]) return safeDecodeSegment(quoted[1]);
  const bare = /filename\s*=\s*([^;\s]+)/i.exec(header);
  return bare?.[1] ? safeDecodeSegment(bare[1]) : null;
}

export function extractFileName(urlStr: string, contentDisposition?: string | null): string {
  const fromHeader = extractContentDispositionFilename(contentDisposition);
  if (fromHeader) return fromHeader;
  const raw = urlStr.split("#")[0]?.split("?")[0]?.split("/").pop() || "document";
  return safeDecodeSegment(raw);
}

export function resolveMimeType(rawMime: string | null | undefined, bytes: Uint8Array): string {
  const base = (rawMime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (base && base !== "application/octet-stream" && base !== "binary/octet-stream") {
    return rawMime?.trim() || base;
  }
  const sniffed = sniffOfficeMimeType(bytes);
  if (sniffed) return sniffed;
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }
  return base;
}

function buildRequestInit(options?: LoadDocumentOptions): RequestInit {
  const init: RequestInit = {};
  if (options?.headers) init.headers = options.headers;
  if (options?.credentials) init.credentials = options.credentials;
  if (options?.signal) init.signal = options.signal;
  return init;
}

function mergeHeaders(
  base: Record<string, string> | undefined,
  extra: Record<string, string>,
): Record<string, string> {
  return { ...(base ?? {}), ...extra };
}

async function probeRangeHead(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
  chunkSize: number,
): Promise<{
  total: number;
  mimeType: string;
  contentDisposition: string | null;
  etag: string | null;
} | null> {
  let headRes: Response;
  try {
    headRes = await fetch(urlStr, { ...buildRequestInit(options), method: "HEAD" });
  } catch {
    return null;
  }
  if (!headRes.ok) return null;
  const acceptRanges = headRes.headers.get("accept-ranges") ?? "";
  const contentLength = Number(headRes.headers.get("content-length") ?? "0");
  if (!acceptRanges.toLowerCase().includes("bytes") || !Number.isFinite(contentLength)) {
    return null;
  }
  const total = Math.floor(contentLength);
  if (total <= chunkSize) return null;
  const maxBytes = resolveMaxDocumentBytes(options);
  if (total > maxBytes) {
    throwSizeLimitExceeded(total, maxBytes);
  }
  return {
    total,
    mimeType: headRes.headers.get("content-type") || "",
    contentDisposition: headRes.headers.get("content-disposition"),
    etag: headRes.headers.get("etag"),
  };
}

function createLinkedAbort(callerSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    controller,
    cleanup: () => callerSignal?.removeEventListener("abort", onAbort),
  };
}

function buildRangeChunks(total: number, chunkSize: number): Array<{ start: number; end: number }> {
  const chunks: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < total; start += chunkSize) {
    chunks.push({ start, end: Math.min(start + chunkSize - 1, total - 1) });
  }
  return chunks;
}

async function fetchSingleRangeChunk(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
  signal: AbortSignal,
  chunk: { start: number; end: number },
  total: number,
  maxBytes: number,
  expectedEtag?: string | null,
): Promise<Uint8Array | null> {
  const rangeRes = await fetch(urlStr, {
    ...buildRequestInit(options),
    signal,
    headers: mergeHeaders(options?.headers, { range: `bytes=${chunk.start}-${chunk.end}` }),
  });
  if (rangeRes.status !== 206) return null;
  const resEtag = rangeRes.headers.get("etag");
  if (expectedEtag && resEtag && resEtag !== expectedEtag) return null;
  const data = new Uint8Array(await rangeRes.arrayBuffer());
  if (
    data.byteLength === 0 ||
    !isValidContentRange(rangeRes.headers.get("content-range"), chunk.start, total, data.byteLength)
  ) {
    return null;
  }
  if (chunk.start + data.byteLength > maxBytes) {
    throwSizeLimitExceeded(chunk.start + data.byteLength, maxBytes);
  }
  return data;
}

async function tryRangeDownload(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
): Promise<LoadedDocumentSource | null> {
  if (options?.enableRangeStreaming === false) return null;
  const chunkSize = options?.rangeChunkSize ?? DEFAULT_RANGE_CHUNK_SIZE;
  if (chunkSize <= 0) return null;

  const head = await probeRangeHead(urlStr, options, chunkSize);
  if (!head) return null;
  const { total, mimeType, contentDisposition, etag } = head;
  const maxBytes = resolveMaxDocumentBytes(options);
  const buffer = new Uint8Array(total);
  const chunks = buildRangeChunks(total, chunkSize);
  const concurrency = Math.max(
    1,
    Math.min(8, Math.floor(options?.rangeConcurrency ?? DEFAULT_RANGE_CONCURRENCY)),
  );
  const { controller, cleanup } = createLinkedAbort(options?.signal);
  let cursor = 0;
  let loaded = 0;
  let fallback = false;
  let fatalError: unknown = null;

  const worker = async () => {
    while (cursor < chunks.length && !fallback && !controller.signal.aborted) {
      const chunk = chunks[cursor++];
      if (!chunk) break;
      try {
        const data = await fetchSingleRangeChunk(
          urlStr,
          options,
          controller.signal,
          chunk,
          total,
          maxBytes,
          etag,
        );
        if (!data) {
          fallback = true;
          controller.abort();
          return;
        }
        buffer.set(data, chunk.start);
        loaded += data.byteLength;
        options?.onProgress?.({
          loaded: Math.min(loaded, total),
          total,
          ratio: Math.min(loaded / total, 1),
        });
      } catch (err) {
        if (!fallback && !options?.signal?.aborted) {
          fatalError = err;
          controller.abort();
        }
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  } finally {
    cleanup();
  }
  if (fatalError) throw fatalError;
  if (options?.signal?.aborted && !fallback) {
    throw options.signal.reason ?? new Error("Download aborted");
  }
  if (fallback || loaded < total) return null;

  return {
    bytes: buffer,
    fileName: extractFileName(urlStr, contentDisposition),
    mimeType: resolveMimeType(mimeType, buffer),
    transferable: true,
  };
}

async function readChunksWithLimit(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  total: number | null,
  maxBytes: number,
  onProgress?: LoadDocumentOptions["onProgress"],
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    loaded += value.byteLength;
    if (loaded > maxBytes) {
      await reader.cancel?.().catch(() => undefined);
      throwSizeLimitExceeded(loaded, maxBytes);
    }
    chunks.push(value);
    onProgress?.({ loaded, total, ratio: total ? Math.min(loaded / total, 1) : null });
  }
  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function readStreamWithProgress(
  res: Response,
  options?: LoadDocumentOptions,
): Promise<Uint8Array> {
  const maxBytes = resolveMaxDocumentBytes(options);
  const rawLen = Number(res.headers.get("content-length") ?? "0");
  const total = Number.isFinite(rawLen) && rawLen > 0 ? Math.floor(rawLen) : null;
  if (total !== null && total > maxBytes) {
    throwSizeLimitExceeded(total, maxBytes);
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) throwSizeLimitExceeded(bytes.byteLength, maxBytes);
    options?.onProgress?.({ loaded: bytes.byteLength, total: total ?? bytes.byteLength, ratio: 1 });
    return bytes;
  }
  return readChunksWithLimit(res.body.getReader(), total, maxBytes, options?.onProgress);
}

async function resolveLocalDocumentSource(
  source: Exclude<DocumentSource, string | URL>,
  maxBytes: number,
  options?: LoadDocumentOptions,
): Promise<LoadedDocumentSource> {
  if (source instanceof Blob) {
    if (source.size > maxBytes) throwSizeLimitExceeded(source.size, maxBytes);
    const bytes =
      source.size > LOCAL_CHUNK_STREAM_THRESHOLD_BYTES
        ? await readBlobInChunks(source, {
            maxDocumentBytes: maxBytes,
            signal: options?.signal,
            onProgress: options?.onProgress,
          })
        : new Uint8Array(await readLocalBuffer(source, options?.signal));
    checkLocalRead(options?.signal);
    if (bytes.byteLength > maxBytes) throwSizeLimitExceeded(bytes.byteLength, maxBytes);
    const fileName =
      typeof File !== "undefined" && source instanceof File ? source.name : "document";
    return { bytes, fileName, mimeType: resolveMimeType(source.type, bytes), transferable: true };
  }
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  if (bytes.byteLength > maxBytes) throwSizeLimitExceeded(bytes.byteLength, maxBytes);
  return { bytes, fileName: "document", mimeType: sniffOfficeMimeType(bytes) };
}

export async function resolveDocumentSource(
  source: DocumentSource,
  options?: LoadDocumentOptions,
): Promise<LoadedDocumentSource> {
  if (typeof source === "string" || source instanceof URL) {
    const urlStr = source.toString();
    const ranged = await tryRangeDownload(urlStr, options);
    if (ranged) return ranged;

    const res = await fetch(urlStr, buildRequestInit(options));
    if (!res.ok) {
      const safeUrl = redactUrlForError(urlStr);
      throw new VellumError(
        "FETCH_FAILED",
        `Failed to fetch document (${res.status} ${res.statusText}): ${safeUrl}`,
        { details: { status: res.status, url: safeUrl } },
      );
    }
    const bytes = await readStreamWithProgress(res, options);
    return {
      bytes,
      fileName: extractFileName(urlStr, res.headers.get("content-disposition")),
      mimeType: resolveMimeType(res.headers.get("content-type"), bytes),
      transferable: true,
    };
  }
  return resolveLocalDocumentSource(source, resolveMaxDocumentBytes(options), options);
}
