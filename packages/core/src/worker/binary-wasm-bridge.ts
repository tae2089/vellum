import { allocUtf8Checked, checkedMalloc, type WasmHeapModule } from "./wasm-memory.js";

/** Default byte threshold above which binary ops route to `vellum_core.wasm`. */
export const DEFAULT_BINARY_WASM_THRESHOLD_BYTES = 32 * 1024;

export interface BinaryWasmExports extends WasmHeapModule {
  _free(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
  UTF8ToString(ptr: number): string;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_free_string(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_free_bytes?(ptr: number, len: number): void;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_encrypt_rc4?(
    keyPtr: number,
    keyLen: number,
    dataPtr: number,
    dataLen: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_encrypt_aes_cbc?(
    keyPtr: number,
    keyLen: number,
    ivPtr: number,
    dataPtr: number,
    dataLen: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_diff_rgba_json?(
    beforePtr: number,
    afterPtr: number,
    len: number,
    width: number,
    height: number,
    threshold: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_diff_text_lines_json?(beforePtr: number, afterPtr: number): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_decode_tiff_page_json?(tiffPtr: number, tiffLen: number, pageIndex: number): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_apply_dicom_lut16_rgba?(
    pixelsPtr: number,
    width: number,
    height: number,
    windowCenter: number,
    windowWidth: number,
    rescaleSlope: number,
    rescaleIntercept: number,
    monochrome1: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_dxf_stream_json?(dxfPtr: number): number;
}

export interface WasmVisualDiffSummary {
  width: number;
  height: number;
  changedPixels: number;
  totalPixels: number;
  changeRatio: number;
}

export interface WasmTextDiffReport {
  ops: Array<{ kind: "equal" | "insert" | "delete"; value: string }>;
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  changeRatio: number;
}

export interface WasmDecodedTiffPage {
  pageIndex: number;
  pageCount: number;
  width: number;
  height: number;
  rgba: number[];
}

export interface WasmDxfStreamDocument {
  entities: Array<Record<string, unknown>>;
  layers: string[];
  truncated: boolean;
}

let registeredBinaryModule: BinaryWasmExports | null = null;

export function setBinaryWasmModule(mod: BinaryWasmExports | null): void {
  registeredBinaryModule = mod;
}

export function getBinaryWasmModule(): BinaryWasmExports | null {
  return registeredBinaryModule;
}

function writeBytes(mod: BinaryWasmExports, data: Uint8Array, label: string): number {
  const ptr = checkedMalloc(mod, data.byteLength, label);
  mod.HEAPU8.set(data, ptr);
  return ptr;
}

function readU32Le(mod: BinaryWasmExports, ptr: number): number {
  const b = mod.HEAPU8;
  return (
    ((b[ptr] ?? 0) |
      ((b[ptr + 1] ?? 0) << 8) |
      ((b[ptr + 2] ?? 0) << 16) |
      ((b[ptr + 3] ?? 0) << 24)) >>>
    0
  );
}

function readAndFreeJson<T>(mod: BinaryWasmExports, ptr: number): T | null {
  if (!ptr) return null;
  try {
    return JSON.parse(mod.UTF8ToString(ptr)) as T;
  } finally {
    mod._vellum_rs_free_string(ptr);
  }
}

export function encryptRc4WithWasm(
  key: Uint8Array,
  data: Uint8Array,
  mod: BinaryWasmExports | null = registeredBinaryModule,
): Uint8Array | null {
  if (!mod?._vellum_rs_encrypt_rc4 || !mod._vellum_rs_free_bytes) return null;
  const keyPtr = writeBytes(mod, key, "rc4-key");
  const dataPtr = writeBytes(mod, data, "rc4-data");
  const outLenPtr = checkedMalloc(mod, 4, "rc4-out-len");
  try {
    const outPtr = mod._vellum_rs_encrypt_rc4(
      keyPtr,
      key.byteLength,
      dataPtr,
      data.byteLength,
      outLenPtr,
    );
    if (!outPtr) return null;
    const outLen = readU32Le(mod, outLenPtr);
    try {
      return new Uint8Array(mod.HEAPU8.slice(outPtr, outPtr + outLen));
    } finally {
      mod._vellum_rs_free_bytes(outPtr, outLen);
    }
  } finally {
    mod.HEAPU8.fill(0, dataPtr, dataPtr + data.byteLength);
    mod.HEAPU8.fill(0, keyPtr, keyPtr + key.byteLength);
    mod._free(outLenPtr);
    mod._free(dataPtr);
    mod._free(keyPtr);
  }
}

export function encryptAesCbcWithWasm(
  key: Uint8Array,
  iv: Uint8Array,
  data: Uint8Array,
  mod: BinaryWasmExports | null = registeredBinaryModule,
): Uint8Array | null {
  if (!mod?._vellum_rs_encrypt_aes_cbc || !mod._vellum_rs_free_bytes || iv.byteLength < 16) {
    return null;
  }
  const keyPtr = writeBytes(mod, key, "aes-key");
  const ivPtr = writeBytes(mod, iv.subarray(0, 16), "aes-iv");
  const dataPtr = writeBytes(mod, data, "aes-data");
  const outLenPtr = checkedMalloc(mod, 4, "aes-out-len");
  try {
    const outPtr = mod._vellum_rs_encrypt_aes_cbc(
      keyPtr,
      key.byteLength,
      ivPtr,
      dataPtr,
      data.byteLength,
      outLenPtr,
    );
    if (!outPtr) return null;
    const outLen = readU32Le(mod, outLenPtr);
    try {
      return new Uint8Array(mod.HEAPU8.slice(outPtr, outPtr + outLen));
    } finally {
      mod._vellum_rs_free_bytes(outPtr, outLen);
    }
  } finally {
    mod.HEAPU8.fill(0, dataPtr, dataPtr + data.byteLength);
    mod.HEAPU8.fill(0, ivPtr, ivPtr + 16);
    mod.HEAPU8.fill(0, keyPtr, keyPtr + key.byteLength);
    mod._free(outLenPtr);
    mod._free(dataPtr);
    mod._free(ivPtr);
    mod._free(keyPtr);
  }
}

export function diffRgbaWithWasm(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
  height: number,
  threshold = 16,
  mod: BinaryWasmExports | null = registeredBinaryModule,
): WasmVisualDiffSummary | null {
  if (!mod?._vellum_rs_diff_rgba_json || before.byteLength !== after.byteLength) return null;
  const beforePtr = writeBytes(mod, before, "diff-before");
  const afterPtr = writeBytes(mod, after, "diff-after");
  try {
    const outPtr = mod._vellum_rs_diff_rgba_json(
      beforePtr,
      afterPtr,
      before.byteLength,
      width,
      height,
      threshold,
    );
    return readAndFreeJson<WasmVisualDiffSummary>(mod, outPtr);
  } finally {
    mod._free(afterPtr);
    mod._free(beforePtr);
  }
}

export function diffTextLinesWithWasm(
  before: string,
  after: string,
  mod: BinaryWasmExports | null = registeredBinaryModule,
): WasmTextDiffReport | null {
  if (!mod?._vellum_rs_diff_text_lines_json) return null;
  const beforePtr = allocUtf8Checked(mod, before, "diff-text-before");
  const afterPtr = allocUtf8Checked(mod, after, "diff-text-after");
  try {
    const outPtr = mod._vellum_rs_diff_text_lines_json(beforePtr, afterPtr);
    return readAndFreeJson<WasmTextDiffReport>(mod, outPtr);
  } finally {
    mod._free(afterPtr);
    mod._free(beforePtr);
  }
}

export function decodeTiffPageWithWasm(
  tiffBytes: Uint8Array,
  pageIndex: number,
  mod: BinaryWasmExports | null = registeredBinaryModule,
): WasmDecodedTiffPage | null {
  if (!mod?._vellum_rs_decode_tiff_page_json) return null;
  const tiffPtr = writeBytes(mod, tiffBytes, "tiff-bytes");
  try {
    const outPtr = mod._vellum_rs_decode_tiff_page_json(tiffPtr, tiffBytes.byteLength, pageIndex);
    return readAndFreeJson<WasmDecodedTiffPage>(mod, outPtr);
  } finally {
    mod._free(tiffPtr);
  }
}

export function applyDicomLut16WithWasm(
  pixels: Uint16Array,
  width: number,
  height: number,
  options: {
    windowCenter: number;
    windowWidth: number;
    rescaleSlope: number;
    rescaleIntercept: number;
    monochrome1?: boolean;
  },
  mod: BinaryWasmExports | null = registeredBinaryModule,
): Uint8Array | null {
  if (!mod?._vellum_rs_apply_dicom_lut16_rgba || !mod._vellum_rs_free_bytes) return null;
  const raw = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  const pxPtr = writeBytes(mod, raw, "dicom-u16");
  const outLenPtr = checkedMalloc(mod, 4, "dicom-out-len");
  try {
    const outPtr = mod._vellum_rs_apply_dicom_lut16_rgba(
      pxPtr,
      width,
      height,
      options.windowCenter,
      options.windowWidth,
      options.rescaleSlope,
      options.rescaleIntercept,
      options.monochrome1 ? 1 : 0,
      outLenPtr,
    );
    if (!outPtr) return null;
    const outLen = readU32Le(mod, outLenPtr);
    try {
      return new Uint8Array(mod.HEAPU8.slice(outPtr, outPtr + outLen));
    } finally {
      mod._vellum_rs_free_bytes(outPtr, outLen);
    }
  } finally {
    mod._free(outLenPtr);
    mod._free(pxPtr);
  }
}

export function parseDxfStreamWithWasm(
  dxfText: string,
  mod: BinaryWasmExports | null = registeredBinaryModule,
): WasmDxfStreamDocument | null {
  if (!mod?._vellum_rs_parse_dxf_stream_json) return null;
  const dxfPtr = allocUtf8Checked(mod, dxfText, "dxf-text");
  try {
    const outPtr = mod._vellum_rs_parse_dxf_stream_json(dxfPtr);
    return readAndFreeJson<WasmDxfStreamDocument>(mod, outPtr);
  } finally {
    mod._free(dxfPtr);
  }
}

/**
 * Runs a binary operation via `vellum_core.wasm` when `sizeBytes >= thresholdBytes`,
 * falling back cleanly to `tsFallback` on unavailability, null result, or WASM error.
 */
export function runBinaryWithWasmFallback<T>(
  sizeBytes: number,
  wasmCall: (mod: BinaryWasmExports) => T | null,
  tsFallback: () => T,
  options?: { thresholdBytes?: number; module?: BinaryWasmExports | null },
): { source: "wasm" | "ts-fallback"; data: T; error?: string } {
  const mod = options?.module !== undefined ? options.module : registeredBinaryModule;
  const threshold = options?.thresholdBytes ?? DEFAULT_BINARY_WASM_THRESHOLD_BYTES;
  if (!mod || sizeBytes < threshold) {
    return { source: "ts-fallback", data: tsFallback() };
  }
  try {
    const res = wasmCall(mod);
    if (res !== null) return { source: "wasm", data: res };
    return { source: "ts-fallback", data: tsFallback(), error: "WASM binary op returned null" };
  } catch (err) {
    return {
      source: "ts-fallback",
      data: tsFallback(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
