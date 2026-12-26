import { VellumError } from "./errors.js";
import type { DocumentSource, LoadProgress } from "./types.js";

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

function localAbortError(signal: AbortSignal): VellumError {
  const reason = signal.reason;
  if (reason instanceof VellumError) return reason;
  const message =
    reason instanceof Error && reason.name !== "AbortError"
      ? reason.message
      : "Document load was aborted.";
  return new VellumError("DOCUMENT_OPEN_FAILED", message, { cause: reason });
}

export function checkLocalRead(signal?: AbortSignal): void {
  if (signal?.aborted) throw localAbortError(signal);
}

/** A caller may cancel while the engine is forwarding progress or resuming from an await. */
export function checkLocalSource(source: DocumentSource, signal?: AbortSignal): void {
  if (source instanceof Blob) checkLocalRead(signal);
}

/** Blob.arrayBuffer has no signal parameter. Stop waiting and discard its eventual result. */
export async function readLocalBuffer(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!signal) return blob.arrayBuffer();
  checkLocalRead(signal);
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(localAbortError(signal));
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([blob.arrayBuffer(), aborted]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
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
  checkLocalRead(signal);
  const chunkSize = Math.max(64 * 1024, Math.floor(options.chunkSize ?? DEFAULT_LOCAL_CHUNK_SIZE));
  const out = new Uint8Array(total);
  if (total === 0) {
    onProgress?.({ loaded: 0, total: 0, ratio: 1 });
    checkLocalRead(signal);
    return out;
  }

  let offset = 0;
  while (offset < total) {
    checkLocalRead(signal);
    const end = Math.min(offset + chunkSize, total);
    const buf = await readLocalBuffer(blob.slice(offset, end), signal);
    checkLocalRead(signal);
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
    checkLocalRead(signal);
    if (view.byteLength === 0) break;
  }
  return offset < total ? out.subarray(0, offset) : out;
}
