import type { PptxParsedPresentation } from "../adapters/pptx/pptx-types.js";
import { VellumError, type VellumErrorCode } from "../errors.js";
import {
  type OoxmlWasmExports,
  parsePptxArchiveWithWasm,
  type WasmPptxArchiveOptions,
} from "./office-wasm-bridge.js";

const WASM_UNAVAILABLE_MESSAGE =
  "Failed to load Vellum WASM engine. Verify that vellum_core.wasm and vellum_core.mjs are served under assetsPath (default: /vellum-assets).";

/**
 * Parses a PPTX archive exclusively via `vellum_core.wasm` (`VPW1` binary protocol).
 * Throws `VellumError("WASM_LOAD_FAILED")` if WASM is unavailable.
 */
export function parsePptxPresentationFromWasm(
  bytes: Uint8Array,
  fileName: string,
  options?: WasmPptxArchiveOptions,
  mod?: OoxmlWasmExports | null,
): PptxParsedPresentation {
  const envelope = parsePptxArchiveWithWasm(bytes, fileName, options, mod);
  if (!envelope) {
    throw new VellumError("WASM_LOAD_FAILED", WASM_UNAVAILABLE_MESSAGE);
  }
  if (!envelope.ok) {
    throw new VellumError(envelope.code as VellumErrorCode, envelope.message);
  }
  return envelope.presentation as unknown as PptxParsedPresentation;
}
