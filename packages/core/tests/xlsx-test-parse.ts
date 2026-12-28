import type { XlsxParsedWorkbook } from "../src/adapters/xlsx/xlsx-types.js";
import type { WasmXlsxWorkbookOptions } from "../src/worker/office-wasm-bridge.js";
import { parseXlsxWorkbookFromWasm } from "../src/worker/xlsx-wasm-hydrate.js";

export {
  colIndexToLetters,
  parseCellRef,
  resolveXlsxColWidth,
} from "../src/adapters/xlsx/xlsx-cols.js";

/**
 * Test helper that parses an XLSX archive through the real compiled `vellum_core.wasm`
 * workbook parser (`parseXlsxWorkbookFromWasm`), replacing the deleted TS `parseXlsxArchive`.
 */
export async function parseXlsxArchive(
  bytes: Uint8Array,
  fileName: string,
  _bounded = false,
  options?: WasmXlsxWorkbookOptions,
): Promise<XlsxParsedWorkbook> {
  // Loaded on use: screen tests import the fixtures of this helper, but cannot load ES modules.
  const { loadRealVellumCoreWasm } = await import("./xlsx-wasm-parity/load-wasm.js");
  const wasm = await loadRealVellumCoreWasm();
  return parseXlsxWorkbookFromWasm(bytes, fileName, options, wasm);
}
