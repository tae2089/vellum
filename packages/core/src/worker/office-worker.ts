import { layoutDocxDocument } from "../adapters/docx/docx-layout.js";
import type { DocxParsedDocument } from "../adapters/docx/docx-types.js";
import type { ClipPlane3d } from "../adapters/model3d-gltf.js";
import type { PptxParsedPresentation } from "../adapters/pptx/pptx-types.js";
import type { XlsxParsedWorkbook } from "../adapters/xlsx/xlsx-types.js";
import {
  diffRgbaBuffers,
  type VisualDiffOptions,
  type VisualDiffResult,
} from "../document-diff.js";
import { toVellumError, VellumError, type VellumErrorCode } from "../errors.js";
import { type BinaryWasmExports, setBinaryWasmModule } from "./binary-wasm-bridge.js";
import { parseDocxDocumentFromWasm } from "./docx-wasm-hydrate.js";
import {
  freeModel3dInWasm,
  type Model3dWasmExports,
  type Model3dWasmRenderResult,
  renderModel3dRgbaWithWasm,
  setModel3dWasmModule,
  uploadModel3dBuffersToWasm,
} from "./model3d-wasm-bridge.js";
import { type Model3dLoadedPayload, parseModel3dInWasm } from "./model3d-wasm-parse.js";
import { getNodeParentPort, loadNodeVellumCoreModule } from "./office-node-worker.js";
import {
  type OoxmlWasmExports,
  registerOfficeWasmInit,
  setOfficeWasmModule,
  type WasmDocxArchiveOptions,
  type WasmPptxArchiveOptions,
  type WasmXlsxWorkbookOptions,
  waitForOfficeWasmReady,
} from "./office-wasm-bridge.js";
import { type AssetIntegrityMap, loadVellumCoreModule } from "./pdfium-loader.js";
import { parsePptxPresentationFromWasm } from "./pptx-wasm-hydrate.js";
import { acceptScriptPolicy } from "./script-approval.js";
import { parseXlsxWorkbookFromWasm } from "./xlsx-wasm-hydrate.js";

export type OfficeWorkerRequest =
  | { id: number; kind: "init-wasm"; wasmBaseUrl: string; assetIntegrity?: AssetIntegrityMap }
  | {
      id: number;
      kind: "docx";
      bytes: ArrayBuffer;
      fileName: string;
      parseOptions?: WasmDocxArchiveOptions;
    }
  | {
      id: number;
      kind: "docx-layout";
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
    }
  | {
      id: number;
      kind: "diff-rgba";
      before: ArrayBuffer;
      after: ArrayBuffer;
      width: number;
      height: number;
      options?: VisualDiffOptions;
    }
  | {
      id: number;
      kind: "model3d-load";
      bytes: ArrayBuffer;
      fileName: string;
      mimeType: string;
    }
  | {
      id: number;
      kind: "model3d-upload";
      positions: ArrayBuffer;
      vertCount: number;
      indices: ArrayBuffer;
      faceCount: number;
      faceColors?: ArrayBuffer;
      center: readonly [number, number, number];
      radius: number;
    }
  | {
      id: number;
      kind: "model3d-render";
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
  | { id: number; kind: "model3d-dispose"; handle: number };

export interface DocxWorkerLayoutResult {
  parsed: DocxParsedDocument;
  pages: ReturnType<typeof layoutDocxDocument>["pages"];
  outline: ReturnType<typeof layoutDocxDocument>["outline"];
}

export type OfficeWorkerResponse =
  | { kind: "ready" }
  | { id: number; ok: true; kind: "init-wasm"; loaded: boolean }
  | { id: number; ok: true; kind: "docx"; result: DocxParsedDocument }
  | { id: number; ok: true; kind: "docx-layout"; result: DocxWorkerLayoutResult }
  | { id: number; ok: true; kind: "pptx"; result: PptxParsedPresentation }
  | { id: number; ok: true; kind: "xlsx"; result: XlsxParsedWorkbook }
  | { id: number; ok: true; kind: "diff-rgba"; result: VisualDiffResult }
  | { id: number; ok: true; kind: "model3d-load"; result: Model3dLoadedPayload | null }
  | { id: number; ok: true; kind: "model3d-upload"; result: number }
  | { id: number; ok: true; kind: "model3d-render"; result: Model3dWasmRenderResult | null }
  | { id: number; ok: true; kind: "model3d-dispose"; result: boolean }
  | { id: number; ok: false; code: VellumErrorCode; message: string };

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<OfficeWorkerRequest>) => void) | null;
  postMessage: (message: OfficeWorkerResponse, transfer?: Transferable[]) => void;
}

type PostOfficeMessage = (message: OfficeWorkerResponse, transfer?: Transferable[]) => void;

function loadOfficeWasm(wasmBaseUrl: string, assetIntegrity?: AssetIntegrityMap) {
  return /^file:\/\//i.test(wasmBaseUrl)
    ? loadNodeVellumCoreModule(wasmBaseUrl, assetIntegrity)
    : loadVellumCoreModule(wasmBaseUrl, assetIntegrity);
}

async function handleModel3dRequest(
  req: Extract<
    OfficeWorkerRequest,
    { kind: "model3d-load" | "model3d-upload" | "model3d-render" | "model3d-dispose" }
  >,
  postMessage: PostOfficeMessage,
): Promise<void> {
  await waitForOfficeWasmReady();
  if (req.kind === "model3d-load") {
    const result = parseModel3dInWasm(new Uint8Array(req.bytes), req.fileName, req.mimeType);
    const transfer: Transferable[] = [];
    if (result) {
      transfer.push(result.packed.positions.buffer, result.packed.indices.buffer);
      if (result.packed.faceColors) transfer.push(result.packed.faceColors.buffer);
    }
    postMessage({ id: req.id, ok: true, kind: "model3d-load", result }, transfer);
    return;
  }
  if (req.kind === "model3d-upload") {
    const handle = uploadModel3dBuffersToWasm({
      positions: new Float32Array(req.positions),
      vertCount: req.vertCount,
      indices: new Uint32Array(req.indices),
      faceCount: req.faceCount,
      ...(req.faceColors ? { faceColors: new Uint8Array(req.faceColors) } : {}),
      center: req.center,
      radius: req.radius,
    });
    postMessage({ id: req.id, ok: true, kind: "model3d-upload", result: handle });
    return;
  }
  if (req.kind === "model3d-render") {
    const result = renderModel3dRgbaWithWasm(req);
    const transfer = result?.pixels ? [result.pixels.buffer] : undefined;
    postMessage({ id: req.id, ok: true, kind: "model3d-render", result }, transfer);
    return;
  }
  const result = freeModel3dInWasm(req.handle);
  postMessage({ id: req.id, ok: true, kind: "model3d-dispose", result });
}

async function handleOfficeRequest(
  req: OfficeWorkerRequest,
  postMessage: PostOfficeMessage,
): Promise<void> {
  try {
    if (req.kind === "init-wasm") {
      const initPromise = loadOfficeWasm(req.wasmBaseUrl, req.assetIntegrity).then(
        (mod) => {
          setOfficeWasmModule(mod as unknown as OoxmlWasmExports);
          setBinaryWasmModule(mod as unknown as BinaryWasmExports);
          setModel3dWasmModule(mod as unknown as Model3dWasmExports);
          return true;
        },
        () => {
          setOfficeWasmModule(null);
          setBinaryWasmModule(null);
          setModel3dWasmModule(null);
          return false;
        },
      );
      registerOfficeWasmInit(initPromise);
      const loaded = await initPromise;
      if (!loaded && req.assetIntegrity) {
        throw new VellumError("WASM_LOAD_FAILED", "Office asset verification failed.");
      }
      postMessage({ id: req.id, ok: true, kind: "init-wasm", loaded });
      return;
    }
    if (req.kind === "diff-rgba") {
      const result = diffRgbaBuffers(
        new Uint8Array(req.before),
        new Uint8Array(req.after),
        req.width,
        req.height,
        req.options,
      );
      postMessage({ id: req.id, ok: true, kind: "diff-rgba", result }, [result.heatmap.buffer]);
      return;
    }
    if (
      req.kind === "model3d-load" ||
      req.kind === "model3d-upload" ||
      req.kind === "model3d-render" ||
      req.kind === "model3d-dispose"
    ) {
      await handleModel3dRequest(req, postMessage);
      return;
    }
    const bytes = new Uint8Array(req.bytes);
    if (req.kind === "docx") {
      await waitForOfficeWasmReady();
      const result = parseDocxDocumentFromWasm(bytes, req.fileName, req.parseOptions);
      postMessage({ id: req.id, ok: true, kind: "docx", result });
      return;
    }
    if (req.kind === "docx-layout") {
      await waitForOfficeWasmReady();
      const parsed = parseDocxDocumentFromWasm(bytes, req.fileName, req.parseOptions);
      const { pages, outline } = layoutDocxDocument(parsed);
      postMessage({
        id: req.id,
        ok: true,
        kind: "docx-layout",
        result: { parsed, pages, outline },
      });
      return;
    }
    if (req.kind === "pptx") {
      await waitForOfficeWasmReady();
      const result = parsePptxPresentationFromWasm(bytes, req.fileName, req.parseOptions);
      postMessage({ id: req.id, ok: true, kind: "pptx", result });
      return;
    }
    await waitForOfficeWasmReady();
    const result = parseXlsxWorkbookFromWasm(bytes, req.fileName, req.parseOptions);
    postMessage({ id: req.id, ok: true, kind: "xlsx", result });
  } catch (err) {
    const vellumErr = toVellumError(err);
    postMessage({
      id: req.id,
      ok: false,
      code: vellumErr.code,
      message: vellumErr.message,
    });
  }
}

if (typeof self !== "undefined") {
  const workerSelf = self as unknown as WorkerGlobalLike;
  const post: PostOfficeMessage = (msg, transfer) =>
    transfer ? workerSelf.postMessage(msg, transfer) : workerSelf.postMessage(msg);
  workerSelf.onmessage = async (event: MessageEvent<OfficeWorkerRequest>) => {
    if (acceptScriptPolicy(event)) return;
    await handleOfficeRequest(event.data, post);
  };
  // No document is transferred until the module and its dependencies have loaded.
  workerSelf.postMessage({ kind: "ready" });
} else {
  const port = getNodeParentPort();
  if (port) {
    const post: PostOfficeMessage = (msg, transfer) =>
      transfer ? port.postMessage(msg, transfer) : port.postMessage(msg);
    port.on("message", (req) => {
      void handleOfficeRequest(req, post);
    });
    port.postMessage({ kind: "ready" });
  }
}
