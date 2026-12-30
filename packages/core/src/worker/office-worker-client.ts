import { layoutDocxDocument } from "../adapters/docx/docx-layout.js";
import type { DocxParsedDocument } from "../adapters/docx/docx-types.js";
import type { PptxParsedPresentation } from "../adapters/pptx/pptx-types.js";
import type { XlsxParsedWorkbook } from "../adapters/xlsx/xlsx-types.js";
import { verifiedAsset } from "../asset-integrity.js";
import {
  diffRgbaBuffers,
  type VisualDiffOptions,
  type VisualDiffResult,
} from "../document-diff.js";
import { assertDiffRgbaLength } from "../document-diff-limits.js";
import { VellumError } from "../errors.js";
import type { EngineOptions } from "../types.js";
import { resolveSafeWasmBaseUrl } from "../url-policy.js";
import { parseDocxDocumentFromWasm } from "./docx-wasm-hydrate.js";
import { canUseNodeOfficeWorker, resolveNodeWasmBaseUrl } from "./office-node-worker.js";
import {
  getOfficeWasmModule,
  type WasmDocxArchiveOptions,
  type WasmPptxArchiveOptions,
  type WasmXlsxWorkbookOptions,
} from "./office-wasm-bridge.js";
import type { DocxWorkerLayoutResult } from "./office-worker.js";
import { dispatchOfficeTask } from "./office-worker-session.js";
import { parsePptxPresentationFromWasm } from "./pptx-wasm-hydrate.js";
import { parseXlsxWorkbookFromWasm } from "./xlsx-wasm-hydrate.js";

export { setOfficeWorkerIdleTimeout } from "./office-worker-session.js";

type OfficeAssets = Pick<
  EngineOptions,
  | "assetsPath"
  | "allowedAssetOrigins"
  | "assetIntegrity"
  | "trustedTypesPolicy"
  | "officeWorkerTimeoutMs"
>;

const officeAssetNames = ["vellum_core.wasm", "vellum_core.mjs"] as const;

function officeIntegrity(map: OfficeAssets["assetIntegrity"]) {
  if (!map) return undefined;
  const digests: Record<string, string> = {};
  for (const name of officeAssetNames) {
    const digest = map[name];
    if (digest !== undefined) digests[name] = digest;
  }
  return Object.keys(digests).length ? digests : undefined;
}

// Non-Worker hosts use the bounded JS parser. Verify the requested
// bytes without ever importing a module or instantiating WASM on this thread.
async function verifyForLocalParser(base: string, digests: Record<string, string>) {
  for (const [name, digest] of Object.entries(digests)) {
    await verifiedAsset(base, name, digest);
  }
}

function copyBytesBuffer(bytes: Uint8Array | Uint8ClampedArray): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function runInWorker<T>(
  kind: "docx" | "docx-layout" | "pptx" | "xlsx",
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets,
  fallback: (input: Uint8Array) => Promise<T>,
  parseOptions?: WasmDocxArchiveOptions | WasmPptxArchiveOptions | WasmXlsxWorkbookOptions,
): Promise<T> {
  const assetIntegrity = officeIntegrity(options.assetIntegrity);
  // Every Office parser is in the WASM, so without `assetsPath` it loads from the default one.
  const useNodeWorker = canUseNodeOfficeWorker();
  const wasmBaseUrl = useNodeWorker
    ? resolveNodeWasmBaseUrl(options.assetsPath, options.allowedAssetOrigins, true)
    : resolveSafeWasmBaseUrl(options.assetsPath ?? "/vellum-assets", options.allowedAssetOrigins);
  if (!canUseSeparateModuleWorker()) {
    if (!assetIntegrity || !wasmBaseUrl) return fallback(bytes);
    const input = new Uint8Array(bytes);
    return verifyForLocalParser(wasmBaseUrl, assetIntegrity).then(() => fallback(input));
  }
  // The host may reuse its input before startup or an earlier parse completes.
  const buf = copyBytesBuffer(bytes);
  return dispatchOfficeTask(
    {
      wasmBaseUrl,
      assetIntegrity,
      trustedTypesPolicy: options.trustedTypesPolicy,
      timeoutMs: options.officeWorkerTimeoutMs,
    },
    (id) => ({
      req: {
        id,
        kind,
        bytes: buf,
        fileName,
        ...(parseOptions ? { parseOptions } : {}),
      } as
        | {
            id: number;
            kind: "docx" | "docx-layout";
            bytes: ArrayBuffer;
            fileName: string;
            parseOptions?: WasmDocxArchiveOptions;
          }
        | {
            id: number;
            kind: "pptx";
            bytes: ArrayBuffer;
            fileName: string;
            parseOptions?: WasmPptxArchiveOptions;
          }
        | {
            id: number;
            kind: "xlsx";
            bytes: ArrayBuffer;
            fileName: string;
            parseOptions?: WasmXlsxWorkbookOptions;
          },
      transfer: [buf],
    }),
    () => fallback(new Uint8Array(buf)),
  );
}

function canUseSeparateModuleWorker(): boolean {
  return typeof Worker !== "undefined" || canUseNodeOfficeWorker();
}

export function parseDocxOffThread(
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets = {},
  parseOptions?: WasmDocxArchiveOptions,
): Promise<DocxParsedDocument> {
  const fallback = async (input: Uint8Array): Promise<DocxParsedDocument> => {
    if (getOfficeWasmModule() !== null) {
      return parseDocxDocumentFromWasm(input, fileName, parseOptions);
    }
    throw new VellumError(
      "WASM_LOAD_FAILED",
      "Failed to load Vellum WASM engine. Verify that vellum_core.wasm and vellum_core.mjs are served under assetsPath (default: /vellum-assets).",
    );
  };
  return runInWorker<DocxParsedDocument>("docx", bytes, fileName, options, fallback, parseOptions);
}

export function parseAndLayoutDocxOffThread(
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets = {},
  parseOptions?: WasmDocxArchiveOptions,
): Promise<DocxWorkerLayoutResult> {
  const fallback = async (input: Uint8Array): Promise<DocxWorkerLayoutResult> => {
    if (getOfficeWasmModule() !== null) {
      const parsed = parseDocxDocumentFromWasm(input, fileName, parseOptions);
      const { pages, outline } = layoutDocxDocument(parsed);
      return { parsed, pages, outline };
    }
    throw new VellumError(
      "WASM_LOAD_FAILED",
      "Failed to load Vellum WASM engine. Verify that vellum_core.wasm and vellum_core.mjs are served under assetsPath (default: /vellum-assets).",
    );
  };
  return runInWorker<DocxWorkerLayoutResult>(
    "docx-layout",
    bytes,
    fileName,
    options,
    fallback,
    parseOptions,
  );
}

export function parsePptxOffThread(
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets = {},
  parseOptions?: WasmPptxArchiveOptions,
): Promise<PptxParsedPresentation> {
  const fallback = async (input: Uint8Array): Promise<PptxParsedPresentation> => {
    if (getOfficeWasmModule() !== null) {
      return parsePptxPresentationFromWasm(input, fileName, parseOptions);
    }
    throw new VellumError(
      "WASM_LOAD_FAILED",
      "Failed to load Vellum WASM engine. Verify that vellum_core.wasm and vellum_core.mjs are served under assetsPath (default: /vellum-assets).",
    );
  };
  return runInWorker<PptxParsedPresentation>(
    "pptx",
    bytes,
    fileName,
    options,
    fallback,
    parseOptions,
  );
}

export function parseXlsxOffThread(
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets = {},
  parseOptions?: WasmXlsxWorkbookOptions,
): Promise<XlsxParsedWorkbook> {
  const fallback = async (input: Uint8Array): Promise<XlsxParsedWorkbook> => {
    if (getOfficeWasmModule() !== null) {
      return parseXlsxWorkbookFromWasm(input, fileName, parseOptions);
    }
    throw new VellumError(
      "WASM_LOAD_FAILED",
      "Failed to load Vellum WASM engine. Verify that vellum_core.wasm and vellum_core.mjs are served under assetsPath (default: /vellum-assets).",
    );
  };
  return runInWorker<XlsxParsedWorkbook>("xlsx", bytes, fileName, options, fallback, parseOptions);
}

export async function diffRgbaBuffersOffThread(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: VisualDiffOptions & Pick<EngineOptions, "trustedTypesPolicy">,
): Promise<VisualDiffResult> {
  const { trustedTypesPolicy, ...settings } = options ?? {};
  const fallback = async (left: typeof before, right: typeof after) => {
    if (width * height > 4_194_304) {
      throw new VellumError(
        "OFFICE_FALLBACK_LIMIT",
        "Visual comparison exceeds the main-thread pixel budget.",
      );
    }
    return diffRgbaBuffers(left, right, width, height, settings);
  };
  if (!canUseSeparateModuleWorker()) return fallback(before, after);
  assertDiffRgbaLength(width, height, before.byteLength, after.byteLength);
  const beforeBuf = copyBytesBuffer(before);
  const afterBuf = copyBytesBuffer(after);
  return dispatchOfficeTask(
    trustedTypesPolicy ? { trustedTypesPolicy } : undefined,
    (id) => ({
      req: {
        id,
        kind: "diff-rgba",
        before: beforeBuf,
        after: afterBuf,
        width,
        height,
        options: settings,
      },
      transfer: [beforeBuf, afterBuf],
    }),
    () => fallback(new Uint8Array(beforeBuf), new Uint8Array(afterBuf)),
  );
}
