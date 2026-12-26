import { type BinaryWasmExports, getBinaryWasmModule } from "./binary-wasm-bridge.js";
import { readU32Le } from "./binary-wasm-extra.js";
import { checkedMalloc } from "./wasm-memory.js";

export interface ComputeWasmExports extends BinaryWasmExports {
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_bilinear_downsample?(
    srcPtr: number,
    srcLen: number,
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
    channels: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_unfilter_png_rows?(
    rawPtr: number,
    rawLen: number,
    width: number,
    height: number,
    channels: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_decode_dicom_rle_frame?(
    rlePtr: number,
    rleLen: number,
    width: number,
    height: number,
    bitsAllocated: number,
    samplesPerPixel: number,
    outLenPtr: number,
  ): number;
}

function writeInput(mod: BinaryWasmExports, data: Uint8Array, label: string): number {
  const ptr = checkedMalloc(mod, data.byteLength, label);
  mod.HEAPU8.set(data, ptr);
  return ptr;
}

function copyAndFree(mod: BinaryWasmExports, outPtr: number, outLen: number): Uint8Array {
  try {
    return new Uint8Array(mod.HEAPU8.slice(outPtr, outPtr + outLen));
  } finally {
    mod._vellum_rs_free_bytes?.(outPtr, outLen);
  }
}

/** Bilinearly resamples interleaved 8-bit image pixels via `vellum_core.wasm`. */
export function bilinearDownsampleWithWasm(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  channels: number,
  mod: ComputeWasmExports | null = getBinaryWasmModule() as ComputeWasmExports | null,
): Uint8Array | null {
  if (!mod?._vellum_rs_bilinear_downsample || !mod._vellum_rs_free_bytes || src.byteLength === 0) {
    return null;
  }
  const srcPtr = writeInput(mod, src, "img-ds-src");
  const outLenPtr = checkedMalloc(mod, 4, "img-ds-len");
  try {
    const outPtr = mod._vellum_rs_bilinear_downsample(
      srcPtr,
      src.byteLength,
      srcW,
      srcH,
      dstW,
      dstH,
      channels,
      outLenPtr,
    );
    if (!outPtr) return null;
    return copyAndFree(mod, outPtr, readU32Le(mod, outLenPtr));
  } finally {
    mod._free(outLenPtr);
    mod._free(srcPtr);
  }
}

/** Reverses PNG row prediction filters (0..=4) via `vellum_core.wasm`. */
export function unfilterPngRowsWithWasm(
  raw: Uint8Array,
  width: number,
  height: number,
  channels: number,
  mod: ComputeWasmExports | null = getBinaryWasmModule() as ComputeWasmExports | null,
): Uint8Array | null {
  if (!mod?._vellum_rs_unfilter_png_rows || !mod._vellum_rs_free_bytes || raw.byteLength === 0) {
    return null;
  }
  const rawPtr = writeInput(mod, raw, "png-unfilter-raw");
  const outLenPtr = checkedMalloc(mod, 4, "png-unfilter-len");
  try {
    const outPtr = mod._vellum_rs_unfilter_png_rows(
      rawPtr,
      raw.byteLength,
      width,
      height,
      channels,
      outLenPtr,
    );
    if (!outPtr) return null;
    return copyAndFree(mod, outPtr, readU32Le(mod, outLenPtr));
  } finally {
    mod._free(outLenPtr);
    mod._free(rawPtr);
  }
}

/** Decodes an encapsulated DICOM RLE Lossless frame via `vellum_core.wasm`. */
export function decodeDicomRleFrameWithWasm(
  rleBytes: Uint8Array,
  width: number,
  height: number,
  bitsAllocated: number,
  samplesPerPixel: number,
  mod: ComputeWasmExports | null = getBinaryWasmModule() as ComputeWasmExports | null,
): Uint8Array | null {
  if (
    !mod?._vellum_rs_decode_dicom_rle_frame ||
    !mod._vellum_rs_free_bytes ||
    rleBytes.byteLength < 64
  ) {
    return null;
  }
  const rlePtr = writeInput(mod, rleBytes, "dicom-rle-in");
  const outLenPtr = checkedMalloc(mod, 4, "dicom-rle-len");
  try {
    const outPtr = mod._vellum_rs_decode_dicom_rle_frame(
      rlePtr,
      rleBytes.byteLength,
      width,
      height,
      bitsAllocated,
      samplesPerPixel,
      outLenPtr,
    );
    if (!outPtr) return null;
    return copyAndFree(mod, outPtr, readU32Le(mod, outLenPtr));
  } finally {
    mod._free(outLenPtr);
    mod._free(rlePtr);
  }
}
