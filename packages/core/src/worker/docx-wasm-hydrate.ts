import type { DocxParsedDocument } from "../adapters/docx/docx-types.js";
import { VellumError, type VellumErrorCode } from "../errors.js";
import {
  type OoxmlWasmExports,
  parseDocxArchiveWithWasm,
  type WasmDocxArchiveOptions,
} from "./office-wasm-bridge.js";

const WASM_UNAVAILABLE_MESSAGE =
  "Failed to load Vellum WASM engine. Verify that vellum_core.wasm and vellum_core.mjs are served under assetsPath (default: /vellum-assets).";

/**
 * Parses a DOCX archive exclusively via `vellum_core.wasm` (`VDW1` binary protocol).
 * Throws `VellumError("WASM_LOAD_FAILED")` if WASM is unavailable.
 */
export function parseDocxDocumentFromWasm(
  bytes: Uint8Array,
  fileName: string,
  options?: WasmDocxArchiveOptions,
  mod?: OoxmlWasmExports | null,
): DocxParsedDocument {
  const envelope = parseDocxArchiveWithWasm(bytes, fileName, options, mod);
  if (!envelope) {
    throw new VellumError("WASM_LOAD_FAILED", WASM_UNAVAILABLE_MESSAGE);
  }
  if (!envelope.ok) {
    throw new VellumError(envelope.code as VellumErrorCode, envelope.message);
  }
  return envelope.document as unknown as DocxParsedDocument;
}
