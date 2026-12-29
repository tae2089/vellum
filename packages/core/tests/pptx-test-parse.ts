import { type ParsePptxOptions, PPTX_MAX_SHAPES } from "../src/adapters/pptx/pptx-style-cache.js";
import type { PptxParsedPresentation } from "../src/adapters/pptx/pptx-types.js";
import type { WasmPptxArchiveOptions } from "../src/worker/office-wasm-bridge.js";
import { parsePptxPresentationFromWasm } from "../src/worker/pptx-wasm-hydrate.js";

export { type ParsePptxOptions, PPTX_MAX_SHAPES };

/**
 * Test helper that parses a PPTX archive through the real compiled `vellum_core.wasm`
 * parser (`parsePptxPresentationFromWasm`), replacing the deleted TS `parsePptxArchive`.
 */
export async function parsePptxArchive(
  bytes: Uint8Array,
  fileName: string,
  _bounded = false,
  options?: WasmPptxArchiveOptions,
): Promise<PptxParsedPresentation> {
  const { loadRealVellumCoreWasm } = await import("./xlsx-wasm-parity/load-wasm.js");
  const wasm = await loadRealVellumCoreWasm();
  return parsePptxPresentationFromWasm(bytes, fileName, options, wasm);
}
