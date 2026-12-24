import { VellumError } from "./errors.js";
import type { DocumentSource, LoadDocumentOptions, LoadedDocumentSource } from "./types.js";

const DEFAULT_RANGE_CHUNK_SIZE = 512 * 1024;

function extractFileName(urlStr: string): string {
  return urlStr.split("?")[0]?.split("/").pop() || "document";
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

async function tryRangeDownload(
  urlStr: string,
  options: LoadDocumentOptions | undefined,
): Promise<LoadedDocumentSource | null> {
  if (options?.enableRangeStreaming === false) return null;
  const chunkSize = options?.rangeChunkSize ?? DEFAULT_RANGE_CHUNK_SIZE;
  if (chunkSize <= 0) return null;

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

  const buffer = new Uint8Array(total);
  let loaded = 0;
  const mimeType = headRes.headers.get("content-type") || "";

  while (loaded < total) {
    const end = Math.min(loaded + chunkSize - 1, total - 1);
    const rangeRes = await fetch(urlStr, {
      ...buildRequestInit(options),
      headers: mergeHeaders(options?.headers, { range: `bytes=${loaded}-${end}` }),
    });
    if (rangeRes.status !== 206) {
      return null;
    }
    const chunk = new Uint8Array(await rangeRes.arrayBuffer());
    if (chunk.byteLength === 0) return null;
    buffer.set(chunk.subarray(0, Math.min(chunk.byteLength, total - loaded)), loaded);
    loaded += chunk.byteLength;
    options?.onProgress?.({
      loaded: Math.min(loaded, total),
      total,
      ratio: Math.min(loaded / total, 1),
    });
  }

  return { bytes: buffer, fileName: extractFileName(urlStr), mimeType };
}

async function readStreamWithProgress(
  res: Response,
  options?: LoadDocumentOptions,
): Promise<Uint8Array> {
  const rawLen = Number(res.headers.get("content-length") ?? "0");
  const total = Number.isFinite(rawLen) && rawLen > 0 ? Math.floor(rawLen) : null;

  if (!res.body || typeof res.body.getReader !== "function") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    options?.onProgress?.({
      loaded: bytes.byteLength,
      total: total ?? bytes.byteLength,
      ratio: 1,
    });
    return bytes;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      options?.onProgress?.({
        loaded,
        total,
        ratio: total ? Math.min(loaded / total, 1) : null,
      });
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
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
      throw new VellumError(
        "FETCH_FAILED",
        `Failed to fetch document (${res.status} ${res.statusText}): ${urlStr}`,
        { details: { status: res.status, url: urlStr } },
      );
    }
    const bytes = await readStreamWithProgress(res, options);
    return {
      bytes,
      fileName: extractFileName(urlStr),
      mimeType: res.headers.get("content-type") || "",
    };
  }
  if (typeof File !== "undefined" && source instanceof File) {
    const buf = await source.arrayBuffer();
    return { bytes: new Uint8Array(buf), fileName: source.name, mimeType: source.type || "" };
  }
  if (source instanceof Blob) {
    const buf = await source.arrayBuffer();
    return { bytes: new Uint8Array(buf), fileName: "document", mimeType: source.type || "" };
  }
  if (source instanceof Uint8Array) {
    return { bytes: source, fileName: "document", mimeType: "" };
  }
  return { bytes: new Uint8Array(source), fileName: "document", mimeType: "" };
}
