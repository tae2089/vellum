import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { OoxmlWasmExports } from "../../src/worker/office-wasm-bridge.js";

const DEFAULT_WASM_DIR = resolve(import.meta.dirname, "../../assets/wasm");
let cachedModule: Promise<OoxmlWasmExports> | null = null;

/**
 * Loads the real compiled `vellum_core.wasm` + `vellum_core.mjs` inside Vitest.
 * Fails loudly when artifacts are absent instead of silently skipping parity checks (#3869).
 */
export async function loadRealVellumCoreWasm(
  wasmDir = DEFAULT_WASM_DIR,
): Promise<OoxmlWasmExports> {
  const jsPath = resolve(wasmDir, "vellum_core.mjs");
  const wasmPath = resolve(wasmDir, "vellum_core.wasm");
  if (!existsSync(jsPath) || !existsSync(wasmPath)) {
    throw new Error(
      `Missing real vellum_core WASM artifacts in "${wasmDir}" (expected vellum_core.mjs and vellum_core.wasm). Run "pnpm build:wasm" first.`,
    );
  }
  const instantiate = async (): Promise<OoxmlWasmExports> => {
    const factoryMod = (await import(pathToFileURL(jsPath).href)) as {
      default: (opts: { wasmBinary: Uint8Array }) => Promise<OoxmlWasmExports>;
    };
    const wasmBinary = new Uint8Array(readFileSync(wasmPath));
    const mod = await factoryMod.default({ wasmBinary });
    if (
      typeof mod._vellum_rs_parse_xlsx_sheet_xml !== "function" ||
      typeof mod._vellum_rs_parse_xlsx_shared_strings_xml !== "function"
    ) {
      throw new Error(
        "Loaded vellum_core.wasm is missing required XLSX parser exports (_vellum_rs_parse_xlsx_sheet_xml / _vellum_rs_parse_xlsx_shared_strings_xml).",
      );
    }
    return mod;
  };
  if (wasmDir === DEFAULT_WASM_DIR) {
    cachedModule ??= instantiate();
    return cachedModule;
  }
  return instantiate();
}
