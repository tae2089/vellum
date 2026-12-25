import type { WorkerTaskPriority } from "./worker-pool.js";

export interface WorkerCallOptions {
  priority?: WorkerTaskPriority;
  signal?: AbortSignal;
  tag?: string;
}

/**
 * Returns `bytes.buffer` when ownership can be safely transferred zero-copy to a Web Worker,
 * otherwise allocates a copy and returns that copy's buffer.
 */
export function prepareTransferableBytes(bytes: Uint8Array, transferable = false): ArrayBuffer {
  const isShared =
    typeof SharedArrayBuffer !== "undefined" && bytes.buffer instanceof SharedArrayBuffer;
  if (
    transferable &&
    !isShared &&
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function createWorkerAbortError(message = "Worker request aborted"): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}
