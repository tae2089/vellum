import { allocUtf8Checked, type WasmHeapModule } from "./wasm-memory.js";

/** Default XML byte threshold above which Office Worker routes parsing to `vellum_core.wasm`. */
export const DEFAULT_OOXML_WASM_THRESHOLD_BYTES = 64 * 1024;

export interface OoxmlWasmExports extends WasmHeapModule {
  _free(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Emscripten runtime method
  UTF8ToString(ptr: number): string;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_free_string(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_xlsx_shared_strings_xml?(xmlPtr: number): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_xlsx_sheet_xml?(
    xmlPtr: number,
    sharedStringsJsonPtr: number,
    maxCells: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_docx_stream_xml?(titlePtr: number, xmlPtr: number): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_parse_pptx_slide_xml?(slideIndex: number, xmlPtr: number): number;
}

export interface WasmXlsxStreamCell {
  row: number;
  col: number;
  ref: string;
  value: string;
  rawType: "s" | "n" | "b" | "str" | "inlineStr";
  styleIndex?: number;
  formula?: string;
}

export interface WasmXlsxStreamSheet {
  rows: number;
  cols: number;
  cells: WasmXlsxStreamCell[];
  merges: Array<{ startRow: number; startCol: number; endRow: number; endCol: number }>;
  hiddenRows?: number[];
  rowHeights?: Array<[number, number]>;
  truncatedCells: boolean;
  omittedCellCount: number;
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

export interface OoxmlRouteResult<T> {
  source: OoxmlEngineSource;
  data: T;
  error?: string;
}

let registeredModule: OoxmlWasmExports | null = null;
const textEncoder = new TextEncoder();

export function setOfficeWasmModule(mod: OoxmlWasmExports | null): void {
  registeredModule = mod;
}

export function getOfficeWasmModule(): OoxmlWasmExports | null {
  return registeredModule;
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

export function parseXlsxSharedStringsWithWasm(
  xml: string,
  mod: OoxmlWasmExports | null = registeredModule,
): string[] | null {
  if (!mod?._vellum_rs_parse_xlsx_shared_strings_xml) return null;
  const xmlPtr = allocUtf8Checked(mod, xml, "xlsx-shared-strings");
  try {
    const outPtr = mod._vellum_rs_parse_xlsx_shared_strings_xml(xmlPtr);
    return readAndFreeJson<string[]>(mod, outPtr);
  } finally {
    mod._free(xmlPtr);
  }
}

export function parseXlsxSheetWithWasm(
  xml: string,
  sharedStrings: readonly string[],
  maxCells = 200_000,
  mod: OoxmlWasmExports | null = registeredModule,
): WasmXlsxStreamSheet | null {
  if (!mod?._vellum_rs_parse_xlsx_sheet_xml) return null;
  const xmlPtr = allocUtf8Checked(mod, xml, "xlsx-sheet");
  const ssPtr = allocUtf8Checked(mod, JSON.stringify(sharedStrings), "xlsx-shared-strings-json");
  try {
    const outPtr = mod._vellum_rs_parse_xlsx_sheet_xml(xmlPtr, ssPtr, maxCells);
    return readAndFreeJson<WasmXlsxStreamSheet>(mod, outPtr);
  } finally {
    mod._free(ssPtr);
    mod._free(xmlPtr);
  }
}

export function parseDocxStreamWithWasm(
  title: string,
  xml: string,
  mod: OoxmlWasmExports | null = registeredModule,
): WasmDocxStreamDocument | null {
  if (!mod?._vellum_rs_parse_docx_stream_xml) return null;
  const titlePtr = allocUtf8Checked(mod, title, "docx-title");
  const xmlPtr = allocUtf8Checked(mod, xml, "docx-xml");
  try {
    const outPtr = mod._vellum_rs_parse_docx_stream_xml(titlePtr, xmlPtr);
    return readAndFreeJson<WasmDocxStreamDocument>(mod, outPtr);
  } finally {
    mod._free(xmlPtr);
    mod._free(titlePtr);
  }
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
