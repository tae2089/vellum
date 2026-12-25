import { VellumError } from "../errors.js";
import { bytesToHex } from "../pdf-crypto.js";
import { sha256Bytes } from "../pdf-sha.js";
import type { PdfiumModule, PdfiumModuleConfig, VellumCoreModule } from "./pdfium-types.js";

type VellumCoreFactory = (opts?: {
  locateFile?: (file: string) => string;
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

export interface TrustedTypesPolicyLike {
  createScript?(input: string): string;
  createScriptURL?(input: string): string;
}

type PdfiumEsmFactory = (config: PdfiumModuleConfig) => PdfiumModuleConfig | void;

export async function loadPdfiumModule(
  wasmBaseUrl: string,
  assetIntegrity?: AssetIntegrityMap,
  trustedTypesPolicy?: TrustedTypesPolicyLike,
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
  const moduleUrl = trustedTypesPolicy?.createScriptURL
    ? trustedTypesPolicy.createScriptURL(rawUrl)
    : rawUrl;
  const imported = (await import(/* @vite-ignore */ moduleUrl)) as {
    default: PdfiumEsmFactory;
  };

  return new Promise<PdfiumModule>((resolve, reject) => {
    let moduleRef: PdfiumModuleConfig | null = null;
    const config: PdfiumModuleConfig = {
      locateFile: (file: string) => `${wasmBaseUrl}/${file}`,
      onRuntimeInitialized: () => {
        const initialized = moduleRef as unknown as PdfiumModule;
        initialized._FPDF_InitLibrary();
        resolve(initialized);
      },
      onAbort: (reason: unknown) => {
        reject(new Error(`PDFium WASM aborted: ${String(reason)}`));
      },
    };
    moduleRef = config;
    try {
      imported.default(config);
    } catch (err) {
      reject(err);
    }
  });
}

export async function loadVellumCoreModule(
  wasmBaseUrl: string,
  assetIntegrity?: AssetIntegrityMap,
): Promise<VellumCoreModule> {
  const expectedWasm = assetIntegrity?.["vellum_core.wasm"];
  if (expectedWasm) {
    const wasmRes = await fetch(`${wasmBaseUrl}/vellum_core_bg.wasm`);
    if (wasmRes.ok) {
      verifyAssetSha256(
        new Uint8Array(await wasmRes.arrayBuffer()),
        expectedWasm,
        "vellum_core.wasm",
      );
    }
  }
  const entryUrl = `${wasmBaseUrl}/vellum_core.mjs`;
  const imported = (await import(/* @vite-ignore */ entryUrl)) as { default: VellumCoreFactory };
  return imported.default({ locateFile: (file: string) => `${wasmBaseUrl}/${file}` });
}
