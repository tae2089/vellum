import { VellumError } from "../errors.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "../worker/binary-wasm-bridge.js";
import { inflateRawWithWasm, inflateZlibWithWasm } from "../worker/binary-wasm-extra.js";

async function runDecompress(
  compressed: Uint8Array,
  format: "deflate" | "deflate-raw",
  maxBytes: number,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "DecompressionStream is unavailable in this runtime for Deflate TIFF decoding.",
    );
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new DecompressionStream(format);
  const readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(copy);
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
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `TIFF Deflate stream exceeds maximum size limit (${maxBytes} bytes).`,
        { details: { reason: "tiff_deflate_limit" } },
      );
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Decompresses a TIFF Deflate/ZIP (compression 8 or 32946) chunk in browsers and Node 20+. */
export async function inflateTiffDeflate(chunk: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (maxBytes >= DEFAULT_BINARY_WASM_THRESHOLD_BYTES) {
    try {
      const wasmOut = inflateZlibWithWasm(chunk, maxBytes) ?? inflateRawWithWasm(chunk, maxBytes);
      if (wasmOut !== null) return wasmOut;
    } catch {
      // Fall back to DecompressionStream below on WASM trap or error.
    }
  }
  try {
    return await runDecompress(chunk, "deflate", maxBytes);
  } catch (err) {
    if (err instanceof VellumError && err.details?.reason === "tiff_deflate_limit") throw err;
    try {
      return await runDecompress(chunk, "deflate-raw", maxBytes);
    } catch (rawErr) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Corrupt Deflate/ZIP TIFF stream.", {
        cause: rawErr,
      });
    }
  }
}
