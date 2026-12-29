import {
  type DecodedDocxEnvelope,
  parseDocxArchiveWithWasm as runDocxArchiveWasm,
  type WasmDocxArchiveOptions,
} from "./docx-wasm-decode.js";

export type { WasmDocxArchiveOptions };
export type WasmDocxArchiveEnvelope = DecodedDocxEnvelope;

import { decodePptxArchiveBinary } from "./pptx-wasm-decode.js";
import { allocUtf8Checked, type WasmHeapModule, withWasmBuffers } from "./wasm-memory.js";
import { decodeXlsxWorkbookBinary } from "./xlsx-wasm-decode.js";

/** Default XML byte threshold above which Office Worker routes parsing to `vellum_core.wasm`. */
export const DEFAULT_OOXML_WASM_THRESHOLD_BYTES = 64 * 1024;

export interface OoxmlWasmExports extends WasmHeapModule {
  _free(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
  UTF8ToString(ptr: number): string;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_free_string(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_free_bytes?(ptr: number, len: number): void;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_xlsx_workbook?(
    bytesPtr: number,
    bytesLen: number,
    fileNamePtr: number,
    optionsJsonPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_xlsx_workbook_bin?(
    bytesPtr: number,
    bytesLen: number,
    fileNamePtr: number,
    optionsJsonPtr: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_pptx_archive?(
    bytesPtr: number,
    bytesLen: number,
    fileNamePtr: number,
    optionsJsonPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_pptx_archive_bin?(
    bytesPtr: number,
    bytesLen: number,
    fileNamePtr: number,
    optionsJsonPtr: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_docx_archive?(
    bytesPtr: number,
    bytesLen: number,
    fileNamePtr: number,
    optionsJsonPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_docx_archive_bin?(
    bytesPtr: number,
    bytesLen: number,
    fileNamePtr: number,
    optionsJsonPtr: number,
    outLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_docx_stream_xml?(titlePtr: number, xmlPtr: number): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_pptx_slide_xml?(slideIndex: number, xmlPtr: number): number;
}

export interface WasmDocxStreamRun {
  text: string;
  hyperlinkId?: string;
  style: {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    fontSize?: number;
    color?: string;
  };
}

export type WasmDocxStreamBlock =
  | {
      kind: "paragraph";
      runs: WasmDocxStreamRun[];
      headingLevel: number | null;
      align: string;
      imageRefs: string[];
      imageSizes?: Array<[number, number]>;
      indentLeft?: number;
      firstLineIndent?: number;
      spaceBefore?: number;
      spaceAfter?: number;
    }
  | { kind: "table"; rows: string[][] }
  | { kind: "pageBreak" };

export interface WasmDocxStreamDocument {
  title: string;
  blocks: WasmDocxStreamBlock[];
  truncated: boolean;
}

export interface WasmPptxStreamSlide {
  slideIndex: number;
  textBoxes: Array<{ x: number; y: number; width: number; height: number; paragraphs: string[] }>;
  tables: Array<{ x: number; y: number; width: number; height: number; rows: string[][] }>;
  images: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
    embedId: string;
    srcRect?: { l: number; t: number; r: number; b: number };
  }>;
  connectors?: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
    strokeColor: string;
    strokeWidth: number;
  }>;
}

export type OoxmlEngineSource = "wasm" | "ts-fallback";
export type ParserPath = "ts" | "wasm";

export interface OoxmlRouteResult<T> {
  source: OoxmlEngineSource;
  data: T;
  error?: string;
}

let registeredModule: OoxmlWasmExports | null = null;
let pendingInit: Promise<boolean> | null = null;
let lockedOfficePath: ParserPath | null = null;
const textEncoder = new TextEncoder();

export function setOfficeWasmModule(mod: OoxmlWasmExports | null): void {
  registeredModule = mod;
  pendingInit = null;
  lockedOfficePath = null;
}

export function getOfficeWasmModule(): OoxmlWasmExports | null {
  return registeredModule;
}

/**
 * Registers the in-flight Office Worker WASM initialization promise so document
 * parsing waits for readiness instead of picking TS on open #1 and WASM on open #2 (#1181).
 */
export function registerOfficeWasmInit(initPromise: Promise<boolean> | null): void {
  pendingInit = initPromise;
}

/**
 * Waits for any registered WASM initialization promise to settle before choosing
 * a deterministic parser path for the document. Resolves immediately when none is pending.
 */
export async function waitForOfficeWasmReady(): Promise<boolean> {
  const init = pendingInit;
  if (init) {
    try {
      const loaded = await init;
      return loaded && registeredModule !== null;
    } catch {
      return false;
    } finally {
      if (pendingInit === init) pendingInit = null;
    }
  }
  return registeredModule !== null;
}

export function getLockedOfficeParserPath(): ParserPath | null {
  return lockedOfficePath;
}

export function lockOfficeParserPath(path: ParserPath): ParserPath {
  if (lockedOfficePath === null) lockedOfficePath = path;
  return lockedOfficePath;
}

export function isOfficeWasmPathAllowed(): boolean {
  return registeredModule !== null && lockedOfficePath !== "ts";
}

export function shouldUseOoxmlWasm(
  xml: string,
  thresholdBytes = DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
): boolean {
  if (!registeredModule) return false;
  if (xml.length >= thresholdBytes) return true;
  return textEncoder.encode(xml).byteLength >= thresholdBytes;
}

function readAndFreeJson<T>(mod: OoxmlWasmExports, outPtr: number): T | null {
  if (!outPtr) return null;
  try {
    const json = mod.UTF8ToString(outPtr);
    return JSON.parse(json) as T;
  } finally {
    mod._vellum_rs_free_string(outPtr);
  }
}

export interface WasmXlsxWorkbookOptions {
  maxTotalCellChars?: number;
  maxSharedStringsChars?: number;
}

export type WasmXlsxWorkbookEnvelope =
  { ok: true; workbook: Record<string, unknown> } | { ok: false; code: string; message: string };

export function parseXlsxWorkbookWithWasm(
  bytes: Uint8Array,
  fileName: string,
  options?: WasmXlsxWorkbookOptions,
  mod: OoxmlWasmExports | null = registeredModule,
  useMaps = false,
): WasmXlsxWorkbookEnvelope | null {
  if (!mod) return null;
  const parseBin = mod._vellum_rs_parse_xlsx_workbook_bin;
  const freeBytes = mod._vellum_rs_free_bytes;
  if (parseBin && freeBytes) {
    return withWasmBuffers(mod, ({ bytes: allocBytes, malloc, utf8 }) => {
      const bytesPtr = bytes.byteLength > 0 ? allocBytes(bytes, "xlsx-archive") : 0;
      const namePtr = utf8(fileName, "xlsx-file-name");
      const optsPtr = options ? utf8(JSON.stringify(options), "xlsx-options") : 0;
      const outLenPtr = malloc(4, "xlsx-bin-len");
      const outPtr = parseBin.call(mod, bytesPtr, bytes.byteLength, namePtr, optsPtr, outLenPtr);
      if (!outPtr) return null;
      const outLen = new DataView(
        mod.HEAPU8.buffer,
        mod.HEAPU8.byteOffset + outLenPtr,
        4,
      ).getUint32(0, true);
      try {
        return decodeXlsxWorkbookBinary(mod.HEAPU8.subarray(outPtr, outPtr + outLen), useMaps);
      } finally {
        freeBytes.call(mod, outPtr, outLen);
      }
    });
  }
  const parse = mod._vellum_rs_parse_xlsx_workbook;
  if (!parse) return null;
  return withWasmBuffers(mod, ({ bytes: allocBytes, utf8 }) => {
    const bytesPtr = bytes.byteLength > 0 ? allocBytes(bytes, "xlsx-archive") : 0;
    const namePtr = utf8(fileName, "xlsx-file-name");
    const optsPtr = options ? utf8(JSON.stringify(options), "xlsx-options") : 0;
    const outPtr = parse.call(mod, bytesPtr, bytes.byteLength, namePtr, optsPtr);
    return readAndFreeJson<WasmXlsxWorkbookEnvelope>(mod, outPtr);
  });
}

export interface WasmPptxArchiveOptions {
  maxSlides?: number;
  maxShapes?: number;
}

export type WasmPptxArchiveEnvelope =
  | { ok: true; presentation: Record<string, unknown> }
  | { ok: false; code: string; message: string };

export function parsePptxArchiveWithWasm(
  bytes: Uint8Array,
  fileName: string,
  options?: WasmPptxArchiveOptions,
  mod: OoxmlWasmExports | null = registeredModule,
): WasmPptxArchiveEnvelope | null {
  if (!mod) return null;
  const parseBin = mod._vellum_rs_parse_pptx_archive_bin;
  const freeBytes = mod._vellum_rs_free_bytes;
  if (parseBin && freeBytes) {
    return withWasmBuffers(mod, ({ bytes: allocBytes, malloc, utf8 }) => {
      const bytesPtr = bytes.byteLength > 0 ? allocBytes(bytes, "pptx-archive") : 0;
      const namePtr = utf8(fileName, "pptx-file-name");
      const optsPtr = options ? utf8(JSON.stringify(options), "pptx-options") : 0;
      const outLenPtr = malloc(4, "pptx-bin-len");
      const outPtr = parseBin.call(mod, bytesPtr, bytes.byteLength, namePtr, optsPtr, outLenPtr);
      if (!outPtr) return null;
      const outLen = new DataView(
        mod.HEAPU8.buffer,
        mod.HEAPU8.byteOffset + outLenPtr,
        4,
      ).getUint32(0, true);
      try {
        return decodePptxArchiveBinary(mod.HEAPU8.subarray(outPtr, outPtr + outLen));
      } finally {
        freeBytes.call(mod, outPtr, outLen);
      }
    });
  }
  const parse = mod._vellum_rs_parse_pptx_archive;
  if (!parse) return null;
  return withWasmBuffers(mod, ({ bytes: allocBytes, utf8 }) => {
    const bytesPtr = bytes.byteLength > 0 ? allocBytes(bytes, "pptx-archive") : 0;
    const namePtr = utf8(fileName, "pptx-file-name");
    const optsPtr = options ? utf8(JSON.stringify(options), "pptx-options") : 0;
    const outPtr = parse.call(mod, bytesPtr, bytes.byteLength, namePtr, optsPtr);
    return readAndFreeJson<WasmPptxArchiveEnvelope>(mod, outPtr);
  });
}

export function parseDocxArchiveWithWasm(
  bytes: Uint8Array,
  fileName: string,
  options?: WasmDocxArchiveOptions,
  mod: OoxmlWasmExports | null = registeredModule,
): WasmDocxArchiveEnvelope | null {
  return runDocxArchiveWasm(bytes, fileName, options, mod);
}

export function parseDocxStreamWithWasm(
  title: string,
  xml: string,
  mod: OoxmlWasmExports | null = registeredModule,
): WasmDocxStreamDocument | null {
  const parse = mod?._vellum_rs_parse_docx_stream_xml;
  if (!mod || !parse) return null;
  return withWasmBuffers(mod, ({ utf8 }) => {
    const titlePtr = utf8(title, "docx-title");
    const xmlPtr = utf8(xml, "docx-xml");
    const outPtr = parse.call(mod, titlePtr, xmlPtr);
    return readAndFreeJson<WasmDocxStreamDocument>(mod, outPtr);
  });
}

export function parsePptxSlideWithWasm(
  slideIndex: number,
  xml: string,
  mod: OoxmlWasmExports | null = registeredModule,
): WasmPptxStreamSlide | null {
  if (!mod?._vellum_rs_parse_pptx_slide_xml) return null;
  const xmlPtr = allocUtf8Checked(mod, xml, "pptx-slide");
  try {
    const outPtr = mod._vellum_rs_parse_pptx_slide_xml(slideIndex, xmlPtr);
    return readAndFreeJson<WasmPptxStreamSlide>(mod, outPtr);
  } finally {
    mod._free(xmlPtr);
  }
}

/**
 * Routes an OOXML parse call to `vellum_core.wasm` when the module is registered and input
 * meets `thresholdBytes`, falling back cleanly to the pure TS parser on error or unavailability.
 */
export function runOoxmlWithWasmFallback<T>(
  xml: string,
  wasmCall: (mod: OoxmlWasmExports) => T | null,
  tsFallback: () => T,
  options?: { thresholdBytes?: number; module?: OoxmlWasmExports | null },
): OoxmlRouteResult<T> {
  const mod = options?.module !== undefined ? options.module : registeredModule;
  const threshold = options?.thresholdBytes ?? DEFAULT_OOXML_WASM_THRESHOLD_BYTES;
  const byteSize = xml.length >= threshold ? xml.length : textEncoder.encode(xml).byteLength;
  if (!mod || byteSize < threshold) {
    return { source: "ts-fallback", data: tsFallback() };
  }
  try {
    const res = wasmCall(mod);
    if (res !== null) return { source: "wasm", data: res };
    return { source: "ts-fallback", data: tsFallback(), error: "WASM parser returned null" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { source: "ts-fallback", data: tsFallback(), error: message };
  }
}
