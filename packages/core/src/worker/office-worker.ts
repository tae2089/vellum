import { layoutDocxDocument } from "../adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../adapters/docx/docx-parser.js";
import { parsePptxArchive } from "../adapters/pptx/pptx-parser.js";
import { parseXlsxArchive } from "../adapters/xlsx/xlsx-parser.js";
import {
  diffRgbaBuffers,
  type VisualDiffOptions,
  type VisualDiffResult,
} from "../document-diff.js";
import { toVellumError, VellumError, type VellumErrorCode } from "../errors.js";
import { type BinaryWasmExports, setBinaryWasmModule } from "./binary-wasm-bridge.js";
import {
  type OoxmlWasmExports,
  registerOfficeWasmInit,
  setOfficeWasmModule,
} from "./office-wasm-bridge.js";
import { type AssetIntegrityMap, loadVellumCoreModule } from "./pdfium-loader.js";
import { acceptScriptPolicy } from "./script-approval.js";

export type OfficeWorkerRequest =
  | { id: number; kind: "init-wasm"; wasmBaseUrl: string; assetIntegrity?: AssetIntegrityMap }
  | { id: number; kind: "docx"; bytes: ArrayBuffer; fileName: string }
  | { id: number; kind: "docx-layout"; bytes: ArrayBuffer; fileName: string }
  | { id: number; kind: "pptx"; bytes: ArrayBuffer; fileName: string }
  | { id: number; kind: "xlsx"; bytes: ArrayBuffer; fileName: string }
  | {
      id: number;
      kind: "diff-rgba";
      before: ArrayBuffer;
      after: ArrayBuffer;
      width: number;
      height: number;
      options?: VisualDiffOptions;
    };

export interface DocxWorkerLayoutResult {
  parsed: Awaited<ReturnType<typeof parseDocxArchive>>;
  pages: ReturnType<typeof layoutDocxDocument>["pages"];
  outline: ReturnType<typeof layoutDocxDocument>["outline"];
}

export type OfficeWorkerResponse =
  | { kind: "ready" }
  | { id: number; ok: true; kind: "init-wasm"; loaded: boolean }
  | { id: number; ok: true; kind: "docx"; result: Awaited<ReturnType<typeof parseDocxArchive>> }
  | { id: number; ok: true; kind: "docx-layout"; result: DocxWorkerLayoutResult }
  | { id: number; ok: true; kind: "pptx"; result: Awaited<ReturnType<typeof parsePptxArchive>> }
  | { id: number; ok: true; kind: "xlsx"; result: Awaited<ReturnType<typeof parseXlsxArchive>> }
  | { id: number; ok: true; kind: "diff-rgba"; result: VisualDiffResult }
  | { id: number; ok: false; code: VellumErrorCode; message: string };

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<OfficeWorkerRequest>) => void) | null;
  postMessage: (message: OfficeWorkerResponse, transfer?: Transferable[]) => void;
}

const workerSelf = self as unknown as WorkerGlobalLike;

workerSelf.onmessage = async (event: MessageEvent<OfficeWorkerRequest>) => {
  if (acceptScriptPolicy(event)) return;
  const req = event.data;
  try {
    if (req.kind === "init-wasm") {
      const initPromise = loadVellumCoreModule(req.wasmBaseUrl, req.assetIntegrity).then(
        (mod) => {
          setOfficeWasmModule(mod as unknown as OoxmlWasmExports);
          setBinaryWasmModule(mod as unknown as BinaryWasmExports);
          return true;
        },
        () => {
          setOfficeWasmModule(null);
          setBinaryWasmModule(null);
          return false;
        },
      );
      registerOfficeWasmInit(initPromise);
      const loaded = await initPromise;
      if (!loaded && req.assetIntegrity) {
        throw new VellumError("WASM_LOAD_FAILED", "Office asset verification failed.");
      }
      workerSelf.postMessage({ id: req.id, ok: true, kind: "init-wasm", loaded });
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
      workerSelf.postMessage({ id: req.id, ok: true, kind: "diff-rgba", result }, [
        result.heatmap.buffer,
      ]);
      return;
    }
    const bytes = new Uint8Array(req.bytes);
    if (req.kind === "docx") {
      const result = await parseDocxArchive(bytes, req.fileName);
      workerSelf.postMessage({ id: req.id, ok: true, kind: "docx", result });
      return;
    }
    if (req.kind === "docx-layout") {
      const parsed = await parseDocxArchive(bytes, req.fileName);
      const { pages, outline } = layoutDocxDocument(parsed);
      workerSelf.postMessage({
        id: req.id,
        ok: true,
        kind: "docx-layout",
        result: { parsed, pages, outline },
      });
      return;
    }
    if (req.kind === "pptx") {
      const result = await parsePptxArchive(bytes, req.fileName);
      workerSelf.postMessage({ id: req.id, ok: true, kind: "pptx", result });
      return;
    }
    const result = await parseXlsxArchive(bytes, req.fileName);
    workerSelf.postMessage({ id: req.id, ok: true, kind: "xlsx", result });
  } catch (err) {
    const vellumErr = toVellumError(err);
    workerSelf.postMessage({
      id: req.id,
      ok: false,
      code: vellumErr.code,
      message: vellumErr.message,
    });
  }
};

// No document is transferred until the module and its dependencies have loaded.
workerSelf.postMessage({ kind: "ready" });
