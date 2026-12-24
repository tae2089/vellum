import { VellumError } from "../errors.js";

const MAX_WASM_ALLOC_BYTES = 0x7fffffff;
const textEncoder = new TextEncoder();

export interface WasmAllocModule {
  _malloc(size: number): number;
}

export interface WasmHeapModule extends WasmAllocModule {
  // biome-ignore lint/style/useNamingConvention: Emscripten WASM linear heap symbol
  HEAPU8: Uint8Array;
}

/**
 * Allocates `size` bytes inside a WASM linear heap and throws `VellumError`
 * if the size is invalid or `_malloc` returns NULL (`0`).
 */
export function checkedMalloc(mod: WasmAllocModule, size: number, label = "buffer"): number {
  if (!Number.isFinite(size) || size <= 0 || size > MAX_WASM_ALLOC_BYTES) {
    throw new VellumError("RENDER_FAILED", `Invalid WASM allocation size (${size}) for ${label}.`);
  }
  const intSize = Math.ceil(size);
  const ptr = mod._malloc(intSize);
  if (!ptr) {
    throw new VellumError(
      "RENDER_FAILED",
      `WASM memory allocation failed (${intSize} bytes) for ${label}.`,
    );
  }
  return ptr;
}

/**
 * Encodes a UTF-8 NUL-terminated string into a checked WASM heap allocation.
 */
export function allocUtf8Checked(mod: WasmHeapModule, value: string, label = "string"): number {
  const encoded = textEncoder.encode(value);
  const ptr = checkedMalloc(mod, encoded.byteLength + 1, label);
  mod.HEAPU8.set(encoded, ptr);
  mod.HEAPU8[ptr + encoded.byteLength] = 0;
  return ptr;
}
