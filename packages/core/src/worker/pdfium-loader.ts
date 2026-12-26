import { type AssetIntegrityMap, verifiedAsset } from "../asset-integrity.js";
import type { TrustedTypesPolicyLike } from "../trusted-scripts.js";
import type { PdfWorkerGuard } from "./pdf-worker-guard.js";
import type { PdfiumModule, PdfiumModuleConfig, VellumCoreModule } from "./pdfium-types.js";
import { importRuntime } from "./runtime-assets.js";

export { type AssetIntegrityMap, verifyAssetSha256 } from "../asset-integrity.js";

type VellumCoreFactory = (opts?: {
  locateFile?: (file: string) => string;
  onAbort?: (reason: unknown) => void;
  instantiateWasm?: (
    imports: WebAssembly.Imports,
    receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
  ) => void;
}) => Promise<VellumCoreModule>;

export type { TrustedTypesPolicyLike } from "../trusted-scripts.js";

type PdfiumEsmFactory = (config: PdfiumModuleConfig) => unknown;

export async function loadPdfiumModule(
  wasmBaseUrl: string,
  assetIntegrity?: AssetIntegrityMap,
  trustedTypesPolicy?: TrustedTypesPolicyLike,
  guard?: PdfWorkerGuard,
): Promise<PdfiumModule> {
  const digest = assetIntegrity?.["pdfium.wasm"];
  const wasmBinary =
    digest !== undefined ? await verifiedAsset(wasmBaseUrl, "pdfium.wasm", digest) : undefined;
  const imported = await importRuntime<{ default: PdfiumEsmFactory }>(
    wasmBaseUrl,
    "pdfium.mjs",
    assetIntegrity?.["pdfium.mjs"] ?? assetIntegrity?.["pdfium.js"],
    trustedTypesPolicy,
  );

  guard?.assertActive();
  return new Promise<PdfiumModule>((resolve, reject) => {
    let moduleRef: PdfiumModuleConfig | null = null;
    const config: PdfiumModuleConfig = {
      ...(wasmBinary && { wasmBinary }),
      locateFile: (file: string) => `${wasmBaseUrl}/${file}`,
      onRuntimeInitialized: () => {
        try {
          const raw = moduleRef as unknown as PdfiumModule;
          const initialized = guard?.protect(raw) ?? raw;
          initialized._FPDF_InitLibrary();
          resolve(initialized);
        } catch (error) {
          reject(error);
        }
      },
      onAbort: (reason: unknown) => {
        guard?.onAbort();
        reject(new Error(`PDFium WASM aborted: ${String(reason)}`));
      },
    };
    moduleRef = config;
    try {
      Promise.resolve(imported.default(config)).catch(reject);
    } catch (err) {
      reject(err);
    }
  });
}

export async function loadVellumCoreModule(
  wasmBaseUrl: string,
  assetIntegrity?: AssetIntegrityMap,
  guard?: PdfWorkerGuard,
): Promise<VellumCoreModule> {
  const expectedWasm = assetIntegrity?.["vellum_core.wasm"];
  const expectedEntry = assetIntegrity?.["vellum_core.mjs"];
  const compiled =
    expectedWasm !== undefined
      ? await WebAssembly.compile(
          await verifiedAsset(wasmBaseUrl, "vellum_core.wasm", expectedWasm),
        )
      : undefined;
  const imported = await importRuntime<{ default: VellumCoreFactory }>(
    wasmBaseUrl,
    "vellum_core.mjs",
    expectedEntry,
  );
  guard?.assertActive();
  const core = await imported.default({
    locateFile: (file) => `${wasmBaseUrl}/${file}`,
    ...(guard && { onAbort: guard.onAbort }),
    // The deployed Emscripten factory supports instantiateWasm, not wasmBinary.
    // Pass the checked module itself so initialization never fetches it twice.
    instantiateWasm: compiled
      ? (imports, receive) => receive(new WebAssembly.Instance(compiled, imports), compiled)
      : undefined,
  });
  return guard?.protect(core) ?? core;
}
