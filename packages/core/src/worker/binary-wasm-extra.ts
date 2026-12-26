import type { VisualDiffResult } from "../document-diff.js";
import { type BinaryWasmExports, getBinaryWasmModule } from "./binary-wasm-bridge.js";
import { checkedMalloc } from "./wasm-memory.js";

export interface BinaryWasmExtraExports extends BinaryWasmExports {
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_diff_rgba_heatmap?(
    beforePtr: number,
    afterPtr: number,
    len: number,
    width: number,
    height: number,
    threshold: number,
    outChangedPtr: number,
    outLenPtr: number,
  ): number;
}

export function readU32Le(mod: BinaryWasmExports, ptr: number): number {
  const b = mod.HEAPU8;
  return (
    ((b[ptr] ?? 0) |
      ((b[ptr + 1] ?? 0) << 8) |
      ((b[ptr + 2] ?? 0) << 16) |
      ((b[ptr + 3] ?? 0) << 24)) >>>
    0
  );
}

function writeRawBytes(mod: BinaryWasmExports, data: Uint8Array, label: string): number {
  const ptr = checkedMalloc(mod, data.byteLength, label);
  mod.HEAPU8.set(data, ptr);
  return ptr;
}

/**
 * Computes RGBA visual diff heatmap bytes directly in `vellum_core.wasm`,
 * returning a `Uint8ClampedArray` without JSON serialization overhead.
 */
export function diffRgbaHeatmapWithWasm(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  threshold = 16,
  mod: BinaryWasmExtraExports | null = getBinaryWasmModule() as BinaryWasmExtraExports | null,
): VisualDiffResult | null {
  if (
    !mod?._vellum_rs_diff_rgba_heatmap ||
    !mod._vellum_rs_free_bytes ||
    before.byteLength !== after.byteLength
  ) {
    return null;
  }
  const bView = new Uint8Array(before.buffer, before.byteOffset, before.byteLength);
  const aView = new Uint8Array(after.buffer, after.byteOffset, after.byteLength);
  const beforePtr = writeRawBytes(mod, bView, "diff-hm-before");
  const afterPtr = writeRawBytes(mod, aView, "diff-hm-after");
  const outChangedPtr = checkedMalloc(mod, 4, "diff-hm-changed");
  const outLenPtr = checkedMalloc(mod, 4, "diff-hm-len");
  try {
    const outPtr = mod._vellum_rs_diff_rgba_heatmap(
      beforePtr,
      afterPtr,
      bView.byteLength,
      width,
      height,
      threshold,
      outChangedPtr,
      outLenPtr,
    );
    if (!outPtr) return null;
    const outLen = readU32Le(mod, outLenPtr);
    const changedPixels = readU32Le(mod, outChangedPtr);
    try {
      const copied = mod.HEAPU8.slice(outPtr, outPtr + outLen);
      const totalPixels = width * height;
      return {
        width,
        height,
        changedPixels,
        totalPixels,
        changeRatio: totalPixels === 0 ? 0 : changedPixels / totalPixels,
        heatmap: new Uint8ClampedArray(copied.buffer, copied.byteOffset, copied.byteLength),
      };
    } finally {
      mod._vellum_rs_free_bytes(outPtr, outLen);
    }
  } finally {
    mod._free(outLenPtr);
    mod._free(outChangedPtr);
    mod._free(afterPtr);
    mod._free(beforePtr);
  }
}
