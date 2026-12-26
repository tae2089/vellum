import { isZipBuffer, listZipEntries } from "./adapters/office-zip.js";
import {
  readDocumentResponse,
  resolveMaxDocumentBytes,
  throwSizeLimitExceeded,
} from "./document-response.js";
import { VellumError } from "./errors.js";
import { sniffImageMimeType } from "./image-mime.js";
import {
  checkLocalRead,
  LOCAL_CHUNK_STREAM_THRESHOLD_BYTES,
  readBlobInChunks,
  readLocalBuffer,
} from "./local-file-chunk-reader.js";
import { matchesContentRange } from "./range-chunk-helpers.js";
import {
  downloadHeaders,
  matchesVersion,
  probeRange,
  type RangeVersion,
  rangeHeaders,
} from "./range-version.js";
import type { DocumentSource, LoadDocumentOptions, LoadedDocumentSource } from "./types.js";
import { redactUrlForError } from "./url-policy.js";

export {
  DEFAULT_MAX_DOCUMENT_BYTES,
  resolveMaxDocumentBytes,
  throwSizeLimitExceeded,
} from "./document-response.js";

const DEFAULT_RANGE_CHUNK_SIZE = 512 * 1024;
const DEFAULT_RANGE_CONCURRENCY = 4;
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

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
  const imageType = sniffImageMimeType(bytes);
  if (imageType && base.startsWith("image/")) return imageType;
  if (base && base !== "application/octet-stream" && base !== "binary/octet-stream") {
    return rawMime?.trim() || base;
  }
  const sniffed = imageType || sniffOfficeMimeType(bytes);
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
  if (options?.headers) init.headers = downloadHeaders(options.headers);
  if (options?.credentials) init.credentials = options.credentials;
  if (options?.signal) init.signal = options.signal;
  return init;
}

async function probeRangeHead(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
  chunkSize: number,
): Promise<{
  total: number;
  mimeType: string;
  contentDisposition: string | null;
  version: RangeVersion;
} | null> {
  const head = await probeRange(fetch, urlStr, buildRequestInit(options));
  if (!head) return null;
  const { totalSize: total, version } = head;
  const maxBytes = resolveMaxDocumentBytes(options);
  if (total > maxBytes) throwSizeLimitExceeded(total, maxBytes);
  if (!version || total <= chunkSize) return null;
  return {
    total,
    version,
    mimeType: head.contentType ?? "",
    contentDisposition: head.contentDisposition,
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

async function fetchSingleRangeChunk(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
  signal: AbortSignal,
  chunk: { start: number; end: number },
  total: number,
  maxBytes: number,
  version: RangeVersion,
): Promise<Uint8Array | null> {
  const init = buildRequestInit(options);
  const rangeRes = await fetch(urlStr, {
    ...init,
    signal,
    headers: { ...init.headers, ...rangeHeaders(version, chunk.start, chunk.end) },
  });
  if (rangeRes.status !== 206 || !matchesVersion(rangeRes.headers, version)) {
    void rangeRes.body?.cancel().catch(() => {});
    return null;
  }
  const data = await readDocumentResponse(rangeRes, maxBytes, {
    maxRangeBytes: chunk.end - chunk.start + 1,
  });
  if (
    !matchesContentRange(
      rangeRes.headers.get("content-range"),
      chunk.start,
      chunk.end,
      total,
      data.byteLength,
    )
  ) {
    return null;
  }
  return data;
}

async function tryRangeDownload(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
): Promise<LoadedDocumentSource | null> {
  if (options?.enableRangeStreaming === false) return null;
  const chunkSize = Math.floor(options?.rangeChunkSize ?? DEFAULT_RANGE_CHUNK_SIZE);
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) return null;

  const head = await probeRangeHead(urlStr, options, chunkSize);
  if (!head) return null;
  const { total, mimeType, contentDisposition, version } = head;
  const maxBytes = resolveMaxDocumentBytes(options);
  const buffer = new Uint8Array(total);
  const chunkCount = Math.ceil(total / chunkSize);
  const concurrency = Math.max(
    1,
    Math.min(8, Math.floor(options?.rangeConcurrency ?? DEFAULT_RANGE_CONCURRENCY)),
  );
  const { controller, cleanup } = createLinkedAbort(options?.signal);
  let cursor = 0;
  let loaded = 0;
  let fallback = false;
  let fatalError: unknown = null;

  const onError = (err: unknown) => {
    if (!controller.signal.aborted) {
      fatalError = err;
      controller.abort();
    }
  };

  const worker = async () => {
    while (cursor < chunkCount && !controller.signal.aborted) {
      const start = cursor++ * chunkSize;
      const chunk = { start, end: Math.min(start + chunkSize, total) - 1 };
      try {
        const data = await fetchSingleRangeChunk(
          urlStr,
          options,
          controller.signal,
          chunk,
          total,
          maxBytes,
          version,
        );
        if (!data) {
          fallback = true;
          controller.abort();
          return;
        }
        if (controller.signal.aborted) return;
        buffer.set(data, chunk.start);
        loaded += data.byteLength;
        options?.onProgress?.({
          loaded: Math.min(loaded, total),
          total,
          ratio: Math.min(loaded / total, 1),
        });
      } catch (err) {
        onError(err);
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, chunkCount) }, worker));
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
  return {
    bytes,
    fileName: "document",
    mimeType: sniffImageMimeType(bytes) || sniffOfficeMimeType(bytes),
  };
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
    if (!res.ok || res.status === 206) {
      const safeUrl = redactUrlForError(urlStr);
      throw new VellumError(
        "FETCH_FAILED",
        `Failed to fetch document (${res.status} ${res.statusText}): ${safeUrl}`,
        { details: { status: res.status, url: safeUrl } },
      );
    }
    const bytes = await readDocumentResponse(res, resolveMaxDocumentBytes(options), {
      onProgress: options?.onProgress,
    });
    return {
      bytes,
      fileName: extractFileName(urlStr, res.headers.get("content-disposition")),
      mimeType: resolveMimeType(res.headers.get("content-type"), bytes),
      transferable: true,
    };
  }
  return resolveLocalDocumentSource(source, resolveMaxDocumentBytes(options), options);
}
