import type { DocxParsedDocument } from "../src/adapters/docx/docx-types.js";
import { parseDocxDocumentFromWasm } from "../src/worker/docx-wasm-hydrate.js";
import type { WasmDocxArchiveOptions } from "../src/worker/office-wasm-bridge.js";

/**
 * Test helper that parses a DOCX archive through the real compiled `vellum_core.wasm`
 * parser (`parseDocxDocumentFromWasm`), replacing the deleted TS `parseDocxArchive`.
 */
export async function parseDocxArchive(
  bytes: Uint8Array,
  fileName: string,
  _bounded = false,
  options?: WasmDocxArchiveOptions,
): Promise<DocxParsedDocument> {
  const { loadRealVellumCoreWasm } = await import("./xlsx-wasm-parity/load-wasm.js");
  const wasm = await loadRealVellumCoreWasm();
  return parseDocxDocumentFromWasm(bytes, fileName, options, wasm);
}
