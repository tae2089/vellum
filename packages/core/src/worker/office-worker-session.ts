import { VellumError } from "../errors.js";
import { scriptWorker } from "../script-worker.js";
import type { EngineOptions } from "../types.js";
import {
  canUseNodeOfficeWorker,
  createNodeOfficeWorker,
  type OfficeWorkerHandle,
} from "./office-node-worker.js";
import type { OfficeWorkerRequest, OfficeWorkerResponse } from "./office-worker.js";

const TIMEOUT_MS = 15_000;
type Timer = ReturnType<typeof setTimeout>;
type BuildRequest = (id: number) => { req: OfficeWorkerRequest; transfer: Transferable[] };

function resolveWorkerTimeoutMs(value?: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 && value <= 2_147_483_647
    ? value
    : TIMEOUT_MS;
}

interface OfficeAssets {
  trustedTypesPolicy?: EngineOptions["trustedTypesPolicy"];
  wasmBaseUrl?: string;
  assetIntegrity?: EngineOptions["assetIntegrity"];
  timeoutMs?: EngineOptions["officeWorkerTimeoutMs"];
}

interface Task {
  build: BuildRequest;
  requireIntegrity: boolean;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  fallback: () => Promise<unknown>;
}

let shared: OfficeSession | null = null;
let nextId = 1;
let idleTimeoutMs = 0;

/** Set a shared Office Worker idle interval in milliseconds. Zero (default) disables it. */
export function setOfficeWorkerIdleTimeout(timeoutMs: number): void {
  idleTimeoutMs =
    Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647 ? timeoutMs : 0;
  shared?.scheduleIdleShutdown();
}

function unrefTimer(timer: Timer): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
}

function wrapBrowserWorker(raw: Worker): OfficeWorkerHandle {
  return {
    postMessage(message, transfer) {
      if (transfer) raw.postMessage(message, transfer);
      else raw.postMessage(message);
    },
    terminate() {
      raw.onmessage = raw.onerror = raw.onmessageerror = null;
      raw.terminate();
    },
    setHandlers(handlers) {
      if (!handlers) {
        raw.onmessage = raw.onerror = raw.onmessageerror = null;
        return;
      }
      raw.onmessage = (event: MessageEvent<OfficeWorkerResponse>) => handlers.onMessage(event.data);
      raw.onerror = raw.onmessageerror = handlers.onError;
    },
  };
}

// Each session owns one asset policy. Queue on the host so the only document
// sent to a failed Worker is the active one. No transferred task is replayed.
class OfficeSession {
  private worker: OfficeWorkerHandle | null = null;
  private startup?: Timer;
  private warmup?: { id: number; timer: Timer };
  private active?: { id: number; timer: Timer; task: Task };
  private idleTimer?: Timer;
  private retireAfterTask = false;
  private queue: Task[] = [];

  constructor(readonly assets: OfficeAssets) {}

  private get awaitingVerification() {
    return this.warmup !== undefined && this.assets.assetIntegrity !== undefined;
  }

  private get timeoutMs() {
    return resolveWorkerTimeoutMs(this.assets.timeoutMs);
  }

  matches({ wasmBaseUrl, assetIntegrity, trustedTypesPolicy, timeoutMs }: OfficeAssets) {
    return (
      this.assets.wasmBaseUrl === wasmBaseUrl &&
      this.assets.trustedTypesPolicy === trustedTypesPolicy &&
      this.assets.timeoutMs === timeoutMs &&
      this.assets.assetIntegrity?.["vellum_core.mjs"] === assetIntegrity?.["vellum_core.mjs"] &&
      this.assets.assetIntegrity?.["vellum_core.wasm"] === assetIntegrity?.["vellum_core.wasm"]
    );
  }

  scheduleIdleShutdown() {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (this.active || this.startup !== undefined || this.warmup || this.queue.length) return;
    if (shared !== this) return this.stop();
    this.worker?.unref?.();
    if (idleTimeoutMs === 0) return;
    this.idleTimer = setTimeout(() => this.stop(), idleTimeoutMs);
    unrefTimer(this.idleTimer);
  }

  enqueue(task: Task) {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.queue.push(task);
    this.pump();
  }

  private start() {
    let worker: OfficeWorkerHandle;
    try {
      if (typeof globalThis.Worker !== "undefined") {
        const Worker = scriptWorker(this.assets.trustedTypesPolicy);
        worker = wrapBrowserWorker(
          new Worker(new URL("./office-worker.js", import.meta.url), { type: "module" }),
        );
      } else if (canUseNodeOfficeWorker()) {
        worker = createNodeOfficeWorker();
      } else {
        this.startupFailed();
        return;
      }
    } catch {
      this.startupFailed();
      return;
    }
    this.worker = worker;
    this.startup = setTimeout(() => this.startupFailed(), this.timeoutMs);
    worker.setHandlers({
      onMessage: (data) => {
        if (worker === this.worker) this.reply(data);
      },
      onError: () => {
        if (worker !== this.worker) return;
        if (this.startup !== undefined || this.awaitingVerification) return this.startupFailed();
        this.interrupt(
          new VellumError("OFFICE_WORKER_FAILED", "Office Worker stopped during processing."),
        );
      },
    });
  }

  private startupFailed() {
    // No document is transferred until required initialization has succeeded.
    const tasks = this.queue.splice(0);
    this.stop();
    for (const task of tasks) {
      if (task.requireIntegrity) {
        task.reject(new VellumError("WASM_LOAD_FAILED", "Office asset verification failed."));
      } else {
        // An independent comparison may have joined a document's startup queue.
        Promise.resolve().then(task.fallback).then(task.resolve, task.reject);
      }
    }
  }

  private interrupt(error: VellumError) {
    const failed = this.active;
    this.stop();
    failed?.task.reject(error);
    if (this.queue.length) this.pump();
  }

  private stop() {
    clearTimeout(this.idleTimer);
    clearTimeout(this.startup);
    clearTimeout(this.warmup?.timer);
    clearTimeout(this.active?.timer);
    this.idleTimer = this.startup = this.warmup = this.active = undefined;
    this.retireAfterTask = false;
    if (this.worker) {
      this.worker.setHandlers(null);
      this.worker.terminate();
      this.worker = null;
    }
    if (shared === this && !this.queue.length) shared = null;
  }

  private warmUp(worker: OfficeWorkerHandle) {
    const { wasmBaseUrl, assetIntegrity } = this.assets;
    if (!wasmBaseUrl) {
      if (assetIntegrity) this.startupFailed();
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      // A late optional WASM load cannot interrupt a running JS parse.
      if (this.warmup?.id !== id) return;
      if (this.awaitingVerification) return this.startupFailed();
      this.warmup = undefined;
      if (this.active) this.retireAfterTask = true;
      else this.stop();
    }, this.timeoutMs);
    this.warmup = { id, timer };
    try {
      worker.postMessage({ id, kind: "init-wasm", wasmBaseUrl, assetIntegrity });
    } catch {
      if (this.awaitingVerification) return this.startupFailed();
      clearTimeout(timer);
      this.warmup = undefined;
    }
  }

  private reply(res: OfficeWorkerResponse) {
    if (!("id" in res)) {
      if (this.startup === undefined || !this.worker) return;
      clearTimeout(this.startup);
      this.startup = undefined;
      this.warmUp(this.worker);
      this.pump();
      return;
    }
    if (res.id === this.warmup?.id) {
      if (this.awaitingVerification && (!res.ok || res.kind !== "init-wasm" || !res.loaded)) {
        return this.startupFailed();
      }
      clearTimeout(this.warmup.timer);
      this.warmup = undefined;
      this.pump();
      return;
    }
    if (this.active?.id !== res.id) return;
    const { task, timer } = this.active;
    clearTimeout(timer);
    this.active = undefined;
    if (!res.ok) task.reject(new VellumError(res.code, res.message));
    else if (res.kind !== "init-wasm") task.resolve(res.result);
    else task.reject(new VellumError("OFFICE_WORKER_FAILED", "Unexpected Office Worker response."));
    this.pump();
  }

  private pump() {
    if (this.active || this.startup !== undefined || this.awaitingVerification) return;
    if (this.retireAfterTask) this.stop();
    if (!this.queue.length) return this.scheduleIdleShutdown();
    if (!this.worker) return this.start();
    const worker = this.worker;
    const task = this.queue.shift();
    if (!task) return;
    worker.ref?.();
    const id = nextId++;
    const timeoutMs = this.timeoutMs;
    const timer = setTimeout(() => {
      if (this.active?.id !== id) return;
      this.interrupt(
        new VellumError("OFFICE_WORKER_TIMEOUT", `Office Worker timed out after ${timeoutMs}ms.`),
      );
    }, timeoutMs);
    this.active = { id, timer, task };
    try {
      const { req, transfer } = task.build(id);
      worker.postMessage(req, transfer);
    } catch (cause) {
      clearTimeout(timer);
      this.active = undefined;
      task.reject(
        new VellumError("DOCUMENT_OPEN_FAILED", "Office Worker request failed.", { cause }),
      );
      this.pump();
    }
  }
}

export function dispatchOfficeTask<T>(
  assets: OfficeAssets | undefined,
  build: BuildRequest,
  fallback: () => Promise<T>,
): Promise<T> {
  if (!shared || (assets && !shared.matches(assets))) {
    const previous = shared;
    shared = new OfficeSession(assets ?? {});
    previous?.scheduleIdleShutdown();
  }
  const session = shared;
  return new Promise<T>((resolve, reject) => {
    session.enqueue({
      build,
      requireIntegrity: assets?.assetIntegrity !== undefined,
      resolve: resolve as Task["resolve"],
      reject,
      fallback,
    });
  });
}
