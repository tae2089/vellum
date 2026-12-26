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
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_decode_tiff_page_rgba?(
    tiffPtr: number,
    tiffLen: number,
    pageIndex: number,
    outMetaPtr: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_inflate_raw?(
    dataPtr: number,
    dataLen: number,
    maxBytes: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_inflate_zlib?(
    dataPtr: number,
    dataLen: number,
    maxBytes: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_analyze_pdf_gc_json?(pdfPtr: number, pdfLen: number): number;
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

export interface WasmDecodedTiffRgba {
  pageIndex: number;
  pageCount: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/**
 * Decodes a TIFF page in `vellum_core.wasm` returning raw RGBA bytes directly
 * (avoids 4x-5x JSON number-array memory bloat, #1203).
 */
export function decodeTiffPageRgbaWithWasm(
  tiffBytes: Uint8Array,
  pageIndex: number,
  mod: BinaryWasmExtraExports | null = getBinaryWasmModule() as BinaryWasmExtraExports | null,
): WasmDecodedTiffRgba | null {
  if (!mod?._vellum_rs_decode_tiff_page_rgba || !mod._vellum_rs_free_bytes) return null;
  const tiffPtr = writeRawBytes(mod, tiffBytes, "tiff-raw-bytes");
  const outMetaPtr = checkedMalloc(mod, 12, "tiff-raw-meta");
  const outLenPtr = checkedMalloc(mod, 4, "tiff-raw-len");
  try {
    const outPtr = mod._vellum_rs_decode_tiff_page_rgba(
      tiffPtr,
      tiffBytes.byteLength,
      pageIndex,
      outMetaPtr,
      outLenPtr,
    );
    if (!outPtr) return null;
    const outLen = readU32Le(mod, outLenPtr);
    const width = readU32Le(mod, outMetaPtr);
    const height = readU32Le(mod, outMetaPtr + 4);
    const pageCount = readU32Le(mod, outMetaPtr + 8);
    try {
      const copied = mod.HEAPU8.slice(outPtr, outPtr + outLen);
      return {
        pageIndex,
        pageCount,
        width,
        height,
        rgba: new Uint8ClampedArray(copied.buffer, copied.byteOffset, copied.byteLength),
      };
    } finally {
      mod._vellum_rs_free_bytes(outPtr, outLen);
    }
  } finally {
    mod._free(outLenPtr);
    mod._free(outMetaPtr);
    mod._free(tiffPtr);
  }
}

function runInflateWithWasm(
  kind: "raw" | "zlib",
  data: Uint8Array,
  maxBytes: number,
  mod: BinaryWasmExtraExports | null,
): Uint8Array | null {
  const fn = kind === "raw" ? mod?._vellum_rs_inflate_raw : mod?._vellum_rs_inflate_zlib;
  if (!mod || !fn || !mod._vellum_rs_free_bytes || data.byteLength === 0 || maxBytes <= 0) {
    return null;
  }
  const cap = Math.min(Math.floor(maxBytes), 0x7fff_ffff);
  const dataPtr = writeRawBytes(mod, data, `inflate-${kind}-in`);
  const outLenPtr = checkedMalloc(mod, 4, `inflate-${kind}-len`);
  try {
    const outPtr = fn.call(mod, dataPtr, data.byteLength, cap, outLenPtr);
    if (!outPtr) return null;
    const outLen = readU32Le(mod, outLenPtr);
    try {
      return new Uint8Array(mod.HEAPU8.slice(outPtr, outPtr + outLen));
    } finally {
      mod._vellum_rs_free_bytes(outPtr, outLen);
    }
  } finally {
    mod._free(outLenPtr);
    mod._free(dataPtr);
  }
}

/** Decompresses a raw RFC 1951 DEFLATE stream via `vellum_core.wasm` with bounded output. */
export function inflateRawWithWasm(
  data: Uint8Array,
  maxBytes: number,
  mod: BinaryWasmExtraExports | null = getBinaryWasmModule() as BinaryWasmExtraExports | null,
): Uint8Array | null {
  return runInflateWithWasm("raw", data, maxBytes, mod);
}

/** Decompresses an RFC 1950 zlib stream via `vellum_core.wasm` with bounded output. */
export function inflateZlibWithWasm(
  data: Uint8Array,
  maxBytes: number,
  mod: BinaryWasmExtraExports | null = getBinaryWasmModule() as BinaryWasmExtraExports | null,
): Uint8Array | null {
  return runInflateWithWasm("zlib", data, maxBytes, mod);
}

export interface WasmPdfGcReport {
  totalObjects: number;
  reachableObjects: number;
  unreachableObjectNumbers: number[];
  duplicateStreams: Array<{ duplicateObj: number; canonicalObj: number; sha256: string }>;
}

/**
 * Runs PDF indirect-object reachability GC and SHA-256 duplicate-stream analysis in
 * `vellum_core.wasm`, returning the parsed JSON report or `null` if unavailable.
 */
export function analyzePdfGcWithWasm(
  pdfBytes: Uint8Array,
  mod: BinaryWasmExtraExports | null = getBinaryWasmModule() as BinaryWasmExtraExports | null,
): WasmPdfGcReport | null {
  if (!mod?._vellum_rs_analyze_pdf_gc_json || pdfBytes.byteLength === 0) return null;
  const pdfPtr = writeRawBytes(mod, pdfBytes, "pdf-gc-in");
  try {
    const outPtr = mod._vellum_rs_analyze_pdf_gc_json(pdfPtr, pdfBytes.byteLength);
    if (!outPtr) return null;
    try {
      return JSON.parse(mod.UTF8ToString(outPtr)) as WasmPdfGcReport;
    } finally {
      mod._vellum_rs_free_string(outPtr);
    }
  } finally {
    mod._free(pdfPtr);
  }
}
