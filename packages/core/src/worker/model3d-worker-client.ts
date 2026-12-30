import type { ClipPlane3d } from "../adapters/model3d-gltf.js";
import type { EngineOptions, LoadedDocumentSource } from "../types.js";
import { resolveSafeWasmBaseUrl } from "../url-policy.js";
import type { Model3dWasmRenderResult, PackedModel3dBuffers } from "./model3d-wasm-bridge.js";
import type { Model3dLoadedPayload } from "./model3d-wasm-parse.js";
import { canUseNodeOfficeWorker, resolveNodeWasmBaseUrl } from "./office-node-worker.js";
import { dispatchOfficeTask } from "./office-worker-session.js";

export type Model3dAssetOptions = Pick<
  EngineOptions,
  | "assetsPath"
  | "allowedAssetOrigins"
  | "assetIntegrity"
  | "trustedTypesPolicy"
  | "officeWorkerTimeoutMs"
>;

const OFFICE_ASSET_NAMES = ["vellum_core.wasm", "vellum_core.mjs"] as const;

function resolveModel3dAssets(options: Model3dAssetOptions) {
  let assetIntegrity: Record<string, string> | undefined;
  if (options.assetIntegrity) {
    const digests: Record<string, string> = {};
    for (const name of OFFICE_ASSET_NAMES) {
      const digest = options.assetIntegrity[name];
      if (digest !== undefined) digests[name] = digest;
    }
    if (Object.keys(digests).length > 0) assetIntegrity = digests;
  }
  const useNodeWorker = canUseNodeOfficeWorker();
  const wasmBaseUrl = useNodeWorker
    ? resolveNodeWasmBaseUrl(options.assetsPath, options.allowedAssetOrigins, true)
    : resolveSafeWasmBaseUrl(options.assetsPath ?? "/vellum-assets", options.allowedAssetOrigins);
  return {
    wasmBaseUrl,
    assetIntegrity,
    trustedTypesPolicy: options.trustedTypesPolicy,
    timeoutMs: options.officeWorkerTimeoutMs,
  };
}

export function canUseModel3dWorker(): boolean {
  return typeof Worker !== "undefined" || canUseNodeOfficeWorker();
}

export interface Model3dRenderRequestParams {
  handle: number;
  rasterWidth: number;
  rasterHeight: number;
  yaw: number;
  pitch: number;
  zoom: number;
  clipPlane?: ClipPlane3d | null;
  maxFaces: number;
  maxPixelSteps: number;
}

/** Parses raw 3D model bytes inside the shared Office Worker WASM store without detaching caller bytes. */
export function loadModel3dOffThread(
  source: LoadedDocumentSource,
  options: Model3dAssetOptions = {},
): Promise<Model3dLoadedPayload | null> {
  const bytesCopy = source.bytes.slice().buffer;
  return dispatchOfficeTask<Model3dLoadedPayload | null>(
    resolveModel3dAssets(options),
    (id) => ({
      req: {
        id,
        kind: "model3d-load",
        bytes: bytesCopy,
        fileName: source.fileName,
        mimeType: source.mimeType,
      },
      transfer: [bytesCopy],
    }),
    async () => null,
  );
}

/** Uploads packed flat 3D buffers to the shared Office Worker WASM `Model3dStore`. */
export function uploadModel3dOffThread(
  packed: PackedModel3dBuffers,
  options: Model3dAssetOptions = {},
): Promise<number> {
  const posCopy = new Float32Array(packed.positions).buffer;
  const idxCopy = new Uint32Array(packed.indices).buffer;
  const colCopy = packed.faceColors ? new Uint8Array(packed.faceColors).buffer : undefined;
  const transfer: Transferable[] = [posCopy, idxCopy];
  if (colCopy) transfer.push(colCopy);
  return dispatchOfficeTask<number>(
    resolveModel3dAssets(options),
    (id) => ({
      req: {
        id,
        kind: "model3d-upload",
        positions: posCopy,
        vertCount: packed.vertCount,
        indices: idxCopy,
        faceCount: packed.faceCount,
        ...(colCopy ? { faceColors: colCopy } : {}),
        center: packed.center,
        radius: packed.radius,
      },
      transfer,
    }),
    async () => 0,
  );
}

/** Renders a stored Worker WASM 3D handle and transfers the RGBA buffer back to the caller. */
export function renderModel3dOffThread(
  params: Model3dRenderRequestParams,
  options: Model3dAssetOptions = {},
): Promise<Model3dWasmRenderResult | null> {
  return dispatchOfficeTask<Model3dWasmRenderResult | null>(
    resolveModel3dAssets(options),
    (id) => ({
      req: {
        id,
        kind: "model3d-render",
        ...params,
      },
      transfer: [],
    }),
    async () => null,
  );
}

/** Disposes a stored Worker WASM 3D handle. */
export function disposeModel3dOffThread(
  handle: number,
  options: Model3dAssetOptions = {},
): Promise<boolean> {
  if (handle <= 0) return Promise.resolve(false);
  return dispatchOfficeTask<boolean>(
    resolveModel3dAssets(options),
    (id) => ({
      req: { id, kind: "model3d-dispose", handle },
      transfer: [],
    }),
    async () => false,
  );
}
