import { VellumError } from "./errors.js";
import type { LoadProgress } from "./types.js";

/** Default slice size (4 MiB) for chunked local `Blob`/`File` reads. */
export const DEFAULT_LOCAL_CHUNK_SIZE = 4 * 1024 * 1024;

/** Files larger than this threshold (8 MiB) are read incrementally via `Blob.slice()`. */
export const LOCAL_CHUNK_STREAM_THRESHOLD_BYTES = 8 * 1024 * 1024;

export interface ReadBlobInChunksOptions {
  maxDocumentBytes: number;
  chunkSize?: number;
  signal?: AbortSignal;
  onProgress?: (progress: LoadProgress) => void;
}

/**
 * Reads a local `Blob`/`File` into a single pre-allocated `Uint8Array` using `Blob.slice()`
 * chunks to avoid double-buffering spikes, honor `AbortSignal`, and report progress.
 */
export async function readBlobInChunks(
  blob: Blob,
  options: ReadBlobInChunksOptions,
): Promise<Uint8Array> {
  const { maxDocumentBytes, signal, onProgress } = options;
  const total = blob.size;
  if (total > maxDocumentBytes) {
    throw new VellumError(
      "FETCH_FAILED",
      `Document size (${total} bytes) exceeds maximum allowed (${maxDocumentBytes} bytes).`,
      { details: { sizeBytes: total, maxDocumentBytes, contentLength: total } },
    );
  }
  if (signal?.aborted) {
    throw signal.reason ?? new VellumError("DOCUMENT_OPEN_FAILED", "Document load was aborted.");
  }
  const chunkSize = Math.max(64 * 1024, Math.floor(options.chunkSize ?? DEFAULT_LOCAL_CHUNK_SIZE));
  const out = new Uint8Array(total);
  if (total === 0) {
    onProgress?.({ loaded: 0, total: 0, ratio: 1 });
    return out;
  }

  let offset = 0;
  while (offset < total) {
    if (signal?.aborted) {
      throw signal.reason ?? new VellumError("DOCUMENT_OPEN_FAILED", "Document load was aborted.");
    }
    const end = Math.min(offset + chunkSize, total);
    const buf = await blob.slice(offset, end).arrayBuffer();
    const view = new Uint8Array(buf);
    if (offset + view.byteLength > total) {
      throw new VellumError(
        "FETCH_FAILED",
        `Local file grew beyond declared size (${total} bytes) while reading.`,
        { details: { sizeBytes: offset + view.byteLength, maxDocumentBytes } },
      );
    }
    out.set(view, offset);
    offset += view.byteLength;
    onProgress?.({ loaded: offset, total, ratio: Math.min(offset / total, 1) });
    if (view.byteLength === 0) break;
  }
  return offset < total ? out.subarray(0, offset) : out;
}
