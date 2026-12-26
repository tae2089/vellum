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
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_compute_hash_2b?(
    pwdPtr: number,
    pwdLen: number,
    saltPtr: number,
    saltLen: number,
    uPtr: number,
    uLen: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_decode_tiff_lzw?(
    srcPtr: number,
    srcLen: number,
    maxLen: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_decode_tiff_ccitt?(
    srcPtr: number,
    srcLen: number,
    width: number,
    height: number,
    flags: number,
    fillOrder: number,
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

/**
 * Computes ISO 32000-2 Algorithm 2.B (PDF 2.0 AES-256) hash via `vellum_core.wasm`,
 * zeroizing password, salt, and `uEntry` heap slices before freeing.
 */
export function computeHash2BWithWasm(
  passwordBytes: Uint8Array,
  salt8: Uint8Array,
  uEntry48: Uint8Array,
  mod: ComputeWasmExports | null = getBinaryWasmModule() as ComputeWasmExports | null,
): Uint8Array | null {
  if (!mod?._vellum_rs_compute_hash_2b || !mod._vellum_rs_free_bytes || salt8.byteLength < 8) {
    return null;
  }
  const pwdPtr = passwordBytes.byteLength > 0 ? writeInput(mod, passwordBytes, "h2b-pwd") : 0;
  const saltPtr = writeInput(mod, salt8, "h2b-salt");
  const uPtr = uEntry48.byteLength > 0 ? writeInput(mod, uEntry48, "h2b-u") : 0;
  const outLenPtr = checkedMalloc(mod, 4, "h2b-out-len");
  try {
    const outPtr = mod._vellum_rs_compute_hash_2b(
      pwdPtr,
      passwordBytes.byteLength,
      saltPtr,
      salt8.byteLength,
      uPtr,
      uEntry48.byteLength,
      outLenPtr,
    );
    if (!outPtr) return null;
    return copyAndFree(mod, outPtr, readU32Le(mod, outLenPtr));
  } finally {
    if (pwdPtr) mod.HEAPU8.fill(0, pwdPtr, pwdPtr + passwordBytes.byteLength);
    mod.HEAPU8.fill(0, saltPtr, saltPtr + salt8.byteLength);
    if (uPtr) mod.HEAPU8.fill(0, uPtr, uPtr + uEntry48.byteLength);
    mod._free(outLenPtr);
    if (uPtr) mod._free(uPtr);
    mod._free(saltPtr);
    if (pwdPtr) mod._free(pwdPtr);
  }
}

/** Decodes a TIFF 6.0 MSB-first LZW byte stream via `vellum_core.wasm`. */
export function decodeTiffLzwWithWasm(
  src: Uint8Array,
  maxLen: number,
  mod: ComputeWasmExports | null = getBinaryWasmModule() as ComputeWasmExports | null,
): Uint8Array | null {
  if (
    !mod?._vellum_rs_decode_tiff_lzw ||
    !mod._vellum_rs_free_bytes ||
    src.byteLength === 0 ||
    maxLen <= 0
  ) {
    return null;
  }
  const cap = Math.min(Math.floor(maxLen), 0x7fff_ffff);
  const srcPtr = writeInput(mod, src, "tiff-lzw-in");
  const outLenPtr = checkedMalloc(mod, 4, "tiff-lzw-len");
  try {
    const outPtr = mod._vellum_rs_decode_tiff_lzw(srcPtr, src.byteLength, cap, outLenPtr);
    if (!outPtr) return null;
    return copyAndFree(mod, outPtr, readU32Le(mod, outLenPtr));
  } finally {
    mod._free(outLenPtr);
    mod._free(srcPtr);
  }
}

/**
 * Decodes a CCITT Group 3/4 bilevel fax stream via `vellum_core.wasm`.
 * `flags`: bit 0 = `group4`, bit 1 = `hasEol`, bit 2 = `is2d`.
 */
export function decodeTiffCcittWithWasm(
  src: Uint8Array,
  width: number,
  height: number,
  flags: number,
  fillOrder = 1,
  mod: ComputeWasmExports | null = getBinaryWasmModule() as ComputeWasmExports | null,
): Uint8Array | null {
  if (
    !mod?._vellum_rs_decode_tiff_ccitt ||
    !mod._vellum_rs_free_bytes ||
    src.byteLength === 0 ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const srcPtr = writeInput(mod, src, "tiff-ccitt-in");
  const outLenPtr = checkedMalloc(mod, 4, "tiff-ccitt-len");
  try {
    const outPtr = mod._vellum_rs_decode_tiff_ccitt(
      srcPtr,
      src.byteLength,
      width,
      height,
      flags,
      fillOrder,
      outLenPtr,
    );
    if (!outPtr) return null;
    return copyAndFree(mod, outPtr, readU32Le(mod, outLenPtr));
  } finally {
    mod._free(outLenPtr);
    mod._free(srcPtr);
  }
}
