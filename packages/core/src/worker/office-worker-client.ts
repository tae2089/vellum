import { layoutDocxDocument } from "../adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../adapters/docx/docx-parser.js";
import type { DocxParsedDocument } from "../adapters/docx/docx-types.js";
import { parsePptxArchive } from "../adapters/pptx/pptx-parser.js";
import type { PptxParsedPresentation } from "../adapters/pptx/pptx-types.js";
import { parseXlsxArchive } from "../adapters/xlsx/xlsx-parser.js";
import type { XlsxParsedWorkbook } from "../adapters/xlsx/xlsx-types.js";
import {
  diffRgbaBuffers,
  type VisualDiffOptions,
  type VisualDiffResult,
} from "../document-diff.js";
import { VellumError } from "../errors.js";
import type {
  DocxWorkerLayoutResult,
  OfficeWorkerRequest,
  OfficeWorkerResponse,
} from "./office-worker.js";

const OFFICE_PARSE_TIMEOUT_MS = 15_000;

interface PendingOfficeTask {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  fallback: () => Promise<unknown>;
  timer: ReturnType<typeof setTimeout>;
}

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let nextId = 1;
const pending = new Map<number, PendingOfficeTask>();
const initWasmCache = new Map<string, Promise<boolean>>();

function ensureOfficeWorker(): Worker {
  if (sharedWorker) return sharedWorker;
  const worker = new Worker(new URL("./office-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<OfficeWorkerResponse>) => {
    const res = event.data;
    const task = pending.get(res.id);
    if (!task) return;
    pending.delete(res.id);
    clearTimeout(task.timer);
    if (res.ok) task.resolve(res.kind === "init-wasm" ? res.loaded : res.result);
    else task.reject(new VellumError(res.code, res.message));
  };
  worker.onerror = () => {
    workerDisabled = true;
    if (sharedWorker === worker) sharedWorker = null;
    worker.terminate();
    const tasks = Array.from(pending.values());
    pending.clear();
    for (const task of tasks) {
      clearTimeout(task.timer);
      task.fallback().then(task.resolve, task.reject);
    }
  };
  sharedWorker = worker;
  return worker;
}

function dispatchOfficeTask<T>(
  buildReq: (id: number) => { req: OfficeWorkerRequest; transfer: Transferable[] },
  fallback: () => Promise<T>,
): Promise<T> {
  if (workerDisabled) return fallback();
  const worker = ensureOfficeWorker();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      if (sharedWorker === worker) sharedWorker = null;
      worker.terminate();
      const timedOut = Array.from(pending.values());
      pending.clear();
      const err = new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Office parser worker timed out after ${OFFICE_PARSE_TIMEOUT_MS}ms.`,
      );
      for (const item of timedOut) {
        clearTimeout(item.timer);
        item.reject(err);
      }
    }, OFFICE_PARSE_TIMEOUT_MS);

    pending.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
      fallback: fallback as () => Promise<unknown>,
      timer,
    });
    const { req, transfer } = buildReq(id);
    worker.postMessage(req, transfer);
  });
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
  fallback: () => Promise<T>,
): Promise<T> {
  return dispatchOfficeTask((id) => {
    const buf = copyBytesBuffer(bytes);
    return { req: { id, kind, bytes: buf, fileName }, transfer: [buf] };
  }, fallback);
}

function canUseSeparateModuleWorker(): boolean {
  if (typeof Worker === "undefined") return false;
  if (typeof navigator !== "undefined") {
    const ua = navigator.userAgent;
    if (/AppleWebKit/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|FxiOS/i.test(ua)) {
      return false;
    }
  }
  return true;
}

export function parseDocxOffThread(
  bytes: Uint8Array,
  fileName: string,
): Promise<DocxParsedDocument> {
  const fallback = () => parseDocxArchive(bytes, fileName);
  return canUseSeparateModuleWorker()
    ? runInWorker<DocxParsedDocument>("docx", bytes, fileName, fallback)
    : fallback();
}

export function parseAndLayoutDocxOffThread(
  bytes: Uint8Array,
  fileName: string,
): Promise<DocxWorkerLayoutResult> {
  const fallback = async (): Promise<DocxWorkerLayoutResult> => {
    const parsed = await parseDocxArchive(bytes, fileName);
    const { pages, outline } = layoutDocxDocument(parsed);
    return { parsed, pages, outline };
  };
  return canUseSeparateModuleWorker()
    ? runInWorker<DocxWorkerLayoutResult>("docx-layout", bytes, fileName, fallback)
    : fallback();
}

export function parsePptxOffThread(
  bytes: Uint8Array,
  fileName: string,
): Promise<PptxParsedPresentation> {
  const fallback = () => parsePptxArchive(bytes, fileName);
  return canUseSeparateModuleWorker()
    ? runInWorker<PptxParsedPresentation>("pptx", bytes, fileName, fallback)
    : fallback();
}

export function parseXlsxOffThread(
  bytes: Uint8Array,
  fileName: string,
): Promise<XlsxParsedWorkbook> {
  const fallback = () => parseXlsxArchive(bytes, fileName);
  return canUseSeparateModuleWorker()
    ? runInWorker<XlsxParsedWorkbook>("xlsx", bytes, fileName, fallback)
    : fallback();
}

export function initOfficeWasmOffThread(wasmBaseUrl: string): Promise<boolean> {
  if (!canUseSeparateModuleWorker()) return Promise.resolve(false);
  const key = wasmBaseUrl.replace(/\/+$/, "");
  const cached = initWasmCache.get(key);
  if (cached) return cached;
  const promise = dispatchOfficeTask(
    (id) => ({ req: { id, kind: "init-wasm", wasmBaseUrl: key }, transfer: [] }),
    async () => false,
  ).catch(() => {
    initWasmCache.delete(key);
    return false;
  });
  initWasmCache.set(key, promise);
  return promise;
}

export function diffRgbaBuffersOffThread(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: VisualDiffOptions,
): Promise<VisualDiffResult> {
  const fallback = async () => diffRgbaBuffers(before, after, width, height, options);
  if (!canUseSeparateModuleWorker()) return fallback();
  return dispatchOfficeTask((id) => {
    const beforeBuf = copyBytesBuffer(before);
    const afterBuf = copyBytesBuffer(after);
    return {
      req: { id, kind: "diff-rgba", before: beforeBuf, after: afterBuf, width, height, options },
      transfer: [beforeBuf, afterBuf],
    };
  }, fallback);
}
