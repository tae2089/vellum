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
  return writeUtf8(mod, value, (size) => checkedMalloc(mod, size, label));
}

function writeUtf8(mod: WasmHeapModule, value: string, allocate: (size: number) => number) {
  const encoded = textEncoder.encode(value);
  const ptr = allocate(encoded.byteLength + 1);
  mod.HEAPU8.set(encoded, ptr);
  mod.HEAPU8[ptr + encoded.byteLength] = 0;
  return ptr;
}

export interface WasmBuffers {
  malloc(size: number, label?: string): number;
  bytes(data: Uint8Array | Uint8ClampedArray, label?: string): number;
  utf8(value: string, label?: string): number;
  utf16(value: string, label?: string): number;
}

/** Temporary inputs and scratch space for one synchronous call. Register each pointer
 * before writing to the heap, and copy results out before returning to the caller.
 * Rust-owned output buffers still use their own ABI-specific release functions.
 */
export function withWasmBuffers<T>(
  mod: WasmHeapModule & { _free(ptr: number): void },
  run: (buffers: WasmBuffers) => T & (T extends PromiseLike<unknown> ? never : unknown),
): T {
  const pointers: number[] = [];
  function malloc(size: number, label?: string) {
    const ptr = checkedMalloc(mod, size, label);
    pointers.push(ptr);
    return ptr;
  }
  try {
    return run({
      malloc,
      bytes(data, label) {
        const ptr = malloc(data.byteLength, label);
        mod.HEAPU8.set(data, ptr);
        return ptr;
      },
      utf8(value, label) {
        return writeUtf8(mod, value, (size) => malloc(size, label));
      },
      utf16(value, label) {
        const size = (value.length + 1) * 2;
        const ptr = malloc(size, label);
        // A successful allocation may have grown memory and replaced the heap view.
        const heap = mod.HEAPU8;
        const view = new DataView(heap.buffer, heap.byteOffset + ptr, size);
        for (let i = 0; i < value.length; i++) view.setUint16(i * 2, value.charCodeAt(i), true);
        view.setUint16(value.length * 2, 0, true);
        return ptr;
      },
    });
  } finally {
    for (let i = pointers.length - 1; i >= 0; i--) mod._free(pointers[i]);
  }
}
