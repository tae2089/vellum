import { once } from "node:events";
import { Worker } from "node:worker_threads";
import type { Mesh3d } from "../../src/adapters/model3d-adapter.js";
import type { VellumErrorCode } from "../../src/errors.js";
import { materializeMesh3dFromPacked } from "../../src/worker/model3d-wasm-parse.js";
import type { OfficeWorkerRequest, OfficeWorkerResponse } from "../../src/worker/office-worker.js";

const workerEntry = new URL("../../dist/worker/office-worker.js", import.meta.url);
const assetsUrl = new URL("../../assets/wasm/", import.meta.url).href;

export interface Model3dParityInput {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mimeType: string;
}

export interface Model3dWorkerLoad {
  readonly request: "model3d-load";
  readonly wasmHandle: number;
  readonly mesh: Mesh3d;
}

export type Model3dWorkerOutcome =
  | { readonly ok: true; readonly load: Model3dWorkerLoad }
  | { readonly ok: false; readonly code: VellumErrorCode };

async function nextResponse(worker: Worker): Promise<OfficeWorkerResponse> {
  const [response] = await once(worker, "message", { signal: AbortSignal.timeout(10_000) });
  return response as OfficeWorkerResponse;
}

async function request(
  worker: Worker,
  payload: OfficeWorkerRequest,
  transfer: ArrayBuffer[] = [],
): Promise<Exclude<OfficeWorkerResponse, { kind: "ready" }>> {
  const pending = nextResponse(worker);
  worker.postMessage(payload, transfer);
  const response = await pending;
  if (!("id" in response) || response.id !== payload.id) {
    throw new Error(`Office Worker returned an unexpected reply for ${payload.kind}`);
  }
  return response;
}

export function requireWasmHandle(sampleId: string, handle: number): void {
  if (!Number.isSafeInteger(handle) || handle <= 0) {
    throw new Error(`[${sampleId}] Office Worker WASM model3d-load produced no live handle`);
  }
}

/** Owns a real Worker and proves WASM execution through its init, load and dispose replies. */
export async function loadModel3dForParity(
  sample: Model3dParityInput,
  wasmBaseUrl = assetsUrl,
): Promise<Model3dWorkerOutcome> {
  const worker = new Worker(workerEntry);
  try {
    const ready = await nextResponse(worker);
    if (!("kind" in ready) || ready.kind !== "ready") {
      throw new Error(`[${sample.id}] Office Worker did not become ready`);
    }
    const init = await request(worker, { id: 1, kind: "init-wasm", wasmBaseUrl });
    if (!init.ok || init.kind !== "init-wasm" || !init.loaded) {
      throw new Error(`[${sample.id}] Office Worker WASM initialization failed`);
    }
    const bytes = sample.bytes.slice().buffer;
    const reply = await request(
      worker,
      {
        id: 2,
        kind: "model3d-load",
        bytes,
        fileName: sample.fileName,
        mimeType: sample.mimeType,
      },
      [bytes],
    );
    if (!reply.ok) return { ok: false, code: reply.code };
    if (reply.kind !== "model3d-load") {
      throw new Error(`[${sample.id}] Office Worker did not return model3d-load`);
    }
    const handle = reply.result?.handle ?? 0;
    requireWasmHandle(sample.id, handle);
    if (!reply.result) throw new Error(`[${sample.id}] Office Worker returned no packed mesh`);
    const mesh = materializeMesh3dFromPacked(reply.result.packed, reply.result.warnings);
    const disposed = await request(worker, { id: 3, kind: "model3d-dispose", handle });
    if (!disposed.ok || disposed.kind !== "model3d-dispose" || !disposed.result) {
      throw new Error(`[${sample.id}] Office Worker could not release its WASM mesh handle`);
    }
    return { ok: true, load: { request: reply.kind, wasmHandle: handle, mesh } };
  } finally {
    await worker.terminate();
  }
}
