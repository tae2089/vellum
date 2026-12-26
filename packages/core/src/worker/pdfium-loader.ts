import { VellumError } from "../errors.js";
import { bytesToHex } from "../pdf-crypto.js";
import { sha256Bytes } from "../pdf-sha.js";
import type { TrustedTypesPolicyLike } from "../trusted-scripts.js";
import type { PdfWorkerGuard } from "./pdf-worker-guard.js";
import type { PdfiumModule, PdfiumModuleConfig, VellumCoreModule } from "./pdfium-types.js";
import { workerScriptUrl } from "./script-approval.js";

type VellumCoreFactory = (opts?: {
  locateFile?: (file: string) => string;
  onAbort?: (reason: unknown) => void;
  instantiateWasm?: (
    imports: WebAssembly.Imports,
    receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
  ) => void;
}) => Promise<VellumCoreModule>;

export type AssetIntegrityMap = Readonly<Record<string, string | undefined>>;

function normalizeSha256Hex(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^sha256[-:]/, "");
}

/**
 * Verifies a fetched runtime asset's SHA-256 digest before executing or instantiating it (#901).
 * Throws `VellumError("WASM_LOAD_FAILED")` on mismatch.
 */
export function verifyAssetSha256(
  bytes: Uint8Array,
  expectedHash: string | undefined,
  assetName: string,
): void {
  if (!expectedHash) return;
  const expected = normalizeSha256Hex(expectedHash);
  const actual = bytesToHex(sha256Bytes(bytes)).toLowerCase();
  if (actual !== expected) {
    throw new VellumError(
      "WASM_LOAD_FAILED",
      `Integrity mismatch for ${assetName} (expected sha256:${expected.slice(0, 12)}..., got sha256:${actual.slice(0, 12)}...).`,
    );
  }
}

export type { TrustedTypesPolicyLike } from "../trusted-scripts.js";

type PdfiumEsmFactory = (config: PdfiumModuleConfig) => unknown;

export async function loadPdfiumModule(
  wasmBaseUrl: string,
  assetIntegrity?: AssetIntegrityMap,
  trustedTypesPolicy?: TrustedTypesPolicyLike,
  guard?: PdfWorkerGuard,
): Promise<PdfiumModule> {
  const rawUrl = `${wasmBaseUrl}/pdfium.mjs`;
  const expectedDigest = assetIntegrity?.["pdfium.mjs"] ?? assetIntegrity?.["pdfium.js"];
  if (expectedDigest) {
    const res = await fetch(rawUrl);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} while fetching ${rawUrl}`);
    }
    verifyAssetSha256(new Uint8Array(await res.arrayBuffer()), expectedDigest, "pdfium.mjs");
  }
  const moduleUrl = await workerScriptUrl(rawUrl, trustedTypesPolicy);
  const imported = (await import(/* @vite-ignore */ moduleUrl)) as {
    default: PdfiumEsmFactory;
  };

  guard?.assertActive();
  return new Promise<PdfiumModule>((resolve, reject) => {
    let moduleRef: PdfiumModuleConfig | null = null;
    const config: PdfiumModuleConfig = {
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

async function verifiedCoreAsset(base: string, name: string, digest: string) {
  const response = await fetch(`${base}/${name}`);
  if (!response.ok) {
    throw new VellumError("WASM_LOAD_FAILED", `HTTP ${response.status} while fetching ${name}.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  verifyAssetSha256(bytes, digest, name);
  return bytes;
}

export async function loadVellumCoreModule(
  wasmBaseUrl: string,
  assetIntegrity?: AssetIntegrityMap,
  guard?: PdfWorkerGuard,
): Promise<VellumCoreModule> {
  const expectedWasm = assetIntegrity?.["vellum_core.wasm"];
  const expectedEntry = assetIntegrity?.["vellum_core.mjs"];
  const compiled = expectedWasm
    ? await WebAssembly.compile(
        await verifiedCoreAsset(wasmBaseUrl, "vellum_core.wasm", expectedWasm),
      )
    : undefined;
  const entry = expectedEntry
    ? await verifiedCoreAsset(wasmBaseUrl, "vellum_core.mjs", expectedEntry)
    : undefined;
  const entryUrl = entry
    ? URL.createObjectURL(new Blob([entry], { type: "text/javascript" }))
    : `${wasmBaseUrl}/vellum_core.mjs`;
  try {
    const approvedUrl = await workerScriptUrl(entryUrl);
    const imported = (await import(/* @vite-ignore */ approvedUrl)) as {
      default: VellumCoreFactory;
    };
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
  } finally {
    if (entry) URL.revokeObjectURL(entryUrl);
  }
}
