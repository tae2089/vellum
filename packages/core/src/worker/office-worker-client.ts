import { parseDocxArchive } from "../adapters/docx/docx-parser.js";
import type { DocxParsedDocument } from "../adapters/docx/docx-types.js";
import { parseXlsxArchive } from "../adapters/xlsx/xlsx-parser.js";
import type { XlsxParsedWorkbook } from "../adapters/xlsx/xlsx-types.js";
import { VellumError } from "../errors.js";
import type { OfficeWorkerRequest, OfficeWorkerResponse } from "./office-worker.js";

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

function ensureOfficeWorker(): Worker {
  if (sharedWorker) {
    return sharedWorker;
  }
  const worker = new Worker(new URL("./office-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<OfficeWorkerResponse>) => {
    const res = event.data;
    const task = pending.get(res.id);
    if (!task) return;
    pending.delete(res.id);
    clearTimeout(task.timer);
    if (res.ok) {
      task.resolve(res.result);
    } else {
      task.reject(new VellumError(res.code, res.message));
    }
  };
  worker.onerror = () => {
    workerDisabled = true;
    if (sharedWorker === worker) {
      sharedWorker = null;
    }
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

function runInWorker<T>(
  kind: "docx" | "xlsx",
  bytes: Uint8Array,
  fileName: string,
  fallback: () => Promise<T>,
): Promise<T> {
  if (workerDisabled) {
    return fallback();
  }
  const worker = ensureOfficeWorker();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const task = pending.get(id);
      if (!task) return;
      if (sharedWorker === worker) {
        sharedWorker = null;
      }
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
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const req: OfficeWorkerRequest = { id, kind, bytes: copy.buffer, fileName };
    worker.postMessage(req, [copy.buffer]);
  });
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
  if (canUseSeparateModuleWorker()) {
    return runInWorker<DocxParsedDocument>("docx", bytes, fileName, () =>
      parseDocxArchive(bytes, fileName),
    );
  }
  return parseDocxArchive(bytes, fileName);
}

export function parseXlsxOffThread(
  bytes: Uint8Array,
  fileName: string,
): Promise<XlsxParsedWorkbook> {
  if (canUseSeparateModuleWorker()) {
    return runInWorker<XlsxParsedWorkbook>("xlsx", bytes, fileName, () =>
      parseXlsxArchive(bytes, fileName),
    );
  }
  return parseXlsxArchive(bytes, fileName);
}
