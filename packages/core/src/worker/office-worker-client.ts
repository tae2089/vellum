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
import type { EngineOptions } from "../types.js";
import { resolveSafeWasmBaseUrl } from "../url-policy.js";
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

type OfficeAssets = Pick<EngineOptions, "assetsPath" | "allowedAssetOrigins" | "assetIntegrity">;

interface OfficeSession {
  key: string;
  worker: Worker;
  pending: Map<number, PendingOfficeTask>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

let shared: OfficeSession | null = null;
let workerDisabled = false;
let nextId = 1;
let idleTimeoutMs = 0;

/** Set a shared Office Worker idle interval in milliseconds. Zero (default) disables it. */
export function setOfficeWorkerIdleTimeout(timeoutMs: number): void {
  idleTimeoutMs =
    Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647 ? timeoutMs : 0;
  if (shared) scheduleIdleShutdown(shared);
}

function cancelIdleShutdown(session: OfficeSession) {
  if (session.idleTimer === undefined) return;
  clearTimeout(session.idleTimer);
  session.idleTimer = undefined;
}

function terminateSession(session: OfficeSession) {
  cancelIdleShutdown(session);
  if (shared === session) shared = null;
  session.worker.onmessage = null;
  session.worker.onerror = null;
  session.worker.terminate();
}

function scheduleIdleShutdown(session: OfficeSession) {
  cancelIdleShutdown(session);
  if (session.pending.size) return;
  if (shared !== session) return terminateSession(session);
  if (idleTimeoutMs === 0) return;
  session.idleTimer = setTimeout(() => {
    if (shared === session && !session.pending.size) terminateSession(session);
  }, idleTimeoutMs);
}

// The Office and binary WASM bridges are global to their Worker. A new policy
// needs a fresh module, while already dispatched parses must be allowed to finish.
function acquireSession(wasmBaseUrl?: string, assetIntegrity?: OfficeAssets["assetIntegrity"]) {
  const key = JSON.stringify([
    wasmBaseUrl,
    assetIntegrity?.["vellum_core.mjs"],
    assetIntegrity?.["vellum_core.wasm"],
  ]);
  if (shared?.key === key) return shared;
  const worker = new Worker(new URL("./office-worker.js", import.meta.url), { type: "module" });
  const pending = new Map<number, PendingOfficeTask>();
  const session: OfficeSession = { key, worker, pending };
  worker.onmessage = (event: MessageEvent<OfficeWorkerResponse>) => {
    const res = event.data;
    const task = pending.get(res.id);
    if (!task) return;
    pending.delete(res.id);
    clearTimeout(task.timer);
    if (res.ok) task.resolve(res.kind === "init-wasm" ? res.loaded : res.result);
    else task.reject(new VellumError(res.code, res.message));
    scheduleIdleShutdown(session);
  };
  worker.onerror = () => {
    if (shared === session) workerDisabled = true;
    terminateSession(session);
    const tasks = Array.from(pending.values());
    pending.clear();
    for (const task of tasks) {
      clearTimeout(task.timer);
      task.fallback().then(task.resolve, task.reject);
    }
  };
  if (shared && !shared.pending.size) terminateSession(shared);
  shared = session;
  if (wasmBaseUrl) {
    // Parsing can start immediately with the JS parser during WASM warm-up.
    void dispatchOfficeTask(
      session,
      (id) => ({ req: { id, kind: "init-wasm", wasmBaseUrl, assetIntegrity }, transfer: [] }),
      async () => false,
    ).catch(() => false);
  }
  return session;
}

function dispatchOfficeTask<T>(
  session: OfficeSession,
  buildReq: (id: number) => { req: OfficeWorkerRequest; transfer: Transferable[] },
  fallback: () => Promise<T>,
): Promise<T> {
  const { worker, pending } = session;
  cancelIdleShutdown(session);
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      terminateSession(session);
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
    try {
      const { req, transfer } = buildReq(id);
      worker.postMessage(req, transfer);
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      scheduleIdleShutdown(session);
      reject(
        new VellumError("DOCUMENT_OPEN_FAILED", "Office Worker request failed.", { cause: error }),
      );
    }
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
  options: OfficeAssets,
  fallback: () => Promise<T>,
): Promise<T> {
  const wasmBaseUrl = options.assetsPath
    ? resolveSafeWasmBaseUrl(options.assetsPath, options.allowedAssetOrigins)
    : undefined;
  if (workerDisabled || !canUseSeparateModuleWorker()) return fallback();
  const session = acquireSession(wasmBaseUrl, options.assetIntegrity);
  return dispatchOfficeTask(
    session,
    (id) => {
      const buf = copyBytesBuffer(bytes);
      return { req: { id, kind, bytes: buf, fileName }, transfer: [buf] };
    },
    fallback,
  );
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
  options: OfficeAssets = {},
): Promise<DocxParsedDocument> {
  const fallback = () => parseDocxArchive(bytes, fileName);
  return runInWorker<DocxParsedDocument>("docx", bytes, fileName, options, fallback);
}

export function parseAndLayoutDocxOffThread(
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets = {},
): Promise<DocxWorkerLayoutResult> {
  const fallback = async (): Promise<DocxWorkerLayoutResult> => {
    const parsed = await parseDocxArchive(bytes, fileName);
    const { pages, outline } = layoutDocxDocument(parsed);
    return { parsed, pages, outline };
  };
  return runInWorker<DocxWorkerLayoutResult>("docx-layout", bytes, fileName, options, fallback);
}

export function parsePptxOffThread(
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets = {},
): Promise<PptxParsedPresentation> {
  const fallback = () => parsePptxArchive(bytes, fileName);
  return runInWorker<PptxParsedPresentation>("pptx", bytes, fileName, options, fallback);
}

export function parseXlsxOffThread(
  bytes: Uint8Array,
  fileName: string,
  options: OfficeAssets = {},
): Promise<XlsxParsedWorkbook> {
  const fallback = () => parseXlsxArchive(bytes, fileName);
  return runInWorker<XlsxParsedWorkbook>("xlsx", bytes, fileName, options, fallback);
}

export function diffRgbaBuffersOffThread(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: VisualDiffOptions,
): Promise<VisualDiffResult> {
  const fallback = async () => diffRgbaBuffers(before, after, width, height, options);
  if (workerDisabled || !canUseSeparateModuleWorker()) return fallback();
  return dispatchOfficeTask(
    shared ?? acquireSession(),
    (id) => {
      const beforeBuf = copyBytesBuffer(before);
      const afterBuf = copyBytesBuffer(after);
      return {
        req: { id, kind: "diff-rgba", before: beforeBuf, after: afterBuf, width, height, options },
        transfer: [beforeBuf, afterBuf],
      };
    },
    fallback,
  );
}
