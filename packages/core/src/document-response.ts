import { VellumError } from "./errors.js";
import type { LoadDocumentOptions } from "./types.js";

export const DEFAULT_MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;
export function resolveMaxDocumentBytes(
  options?: Pick<LoadDocumentOptions, "maxDocumentBytes">,
): number {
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

function checkBytes(sizeBytes: number, maxBytes: number, maxRangeBytes?: number): void {
  if (maxRangeBytes !== undefined && sizeBytes > maxRangeBytes) {
    throw new VellumError("FETCH_FAILED", "HTTP 206 response exceeds the requested byte range.", {
      details: { sizeBytes, maxRangeBytes },
    });
  }
  if (sizeBytes > maxBytes) throwSizeLimitExceeded(sizeBytes, maxBytes);
}

/** Stop before retaining or reporting the first block past the requested limit. */
export async function readDocumentResponse(
  res: Response,
  maxBytes: number,
  options: { maxRangeBytes?: number; onProgress?: LoadDocumentOptions["onProgress"] } = {},
): Promise<Uint8Array> {
  const { maxRangeBytes, onProgress } = options;
  const rawLen = Number(res.headers.get("content-length"));
  const total = Number.isFinite(rawLen) && rawLen > 0 ? Math.floor(rawLen) : null;
  if (total !== null && total > (maxRangeBytes ?? maxBytes)) {
    void res.body?.cancel?.().catch(() => {});
    checkBytes(total, maxBytes, maxRangeBytes);
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    checkBytes(bytes.length, maxBytes, maxRangeBytes);
    onProgress?.({ loaded: bytes.length, total: total ?? bytes.length, ratio: 1 });
    return bytes;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.length) continue;
      loaded += value.byteLength;
      checkBytes(loaded, maxBytes, maxRangeBytes);
      chunks.push(value);
      onProgress?.({ loaded, total, ratio: total ? Math.min(loaded / total, 1) : null });
    }
  } catch (error) {
    // A slow producer must not delay rejection of an oversized response.
    void reader.cancel?.().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock?.();
  }
  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}
