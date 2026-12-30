import { toVellumError, VellumError } from "../errors.js";
import type { WorkerResponse } from "./protocol.js";

export function isWasmTrap(error: unknown): boolean {
  const seen = new Set<unknown>();
  let cause = error;
  while (cause instanceof Error && !seen.has(cause)) {
    if (typeof WebAssembly !== "undefined" && cause instanceof WebAssembly.RuntimeError)
      return true;
    seen.add(cause);
    cause = cause.cause;
  }
  return false;
}

/** One fatal signal retires both WASM modules for this Worker, including in-flight operations. */
export class PdfWorkerGuard {
  private readonly requests = new Set<number>();
  private failure?: VellumError;

  constructor(
    private readonly send: (message: WorkerResponse, transfer?: Transferable[]) => void,
  ) {}

  begin(id: number): boolean {
    if (this.failure) return false;
    this.requests.add(id);
    return true;
  }

  end(id: number): void {
    this.requests.delete(id);
  }

  postMessage(message: WorkerResponse, transfer?: Transferable[]): void {
    if (!this.failure) this.send(message, transfer);
  }

  reportError(id: number, error: unknown): void {
    if (this.failure) return;
    if (isWasmTrap(error)) {
      this.abort(id);
      return;
    }
    const { code, message, details } = toVellumError(error);
    if (code === "FETCH_FAILED" && typeof details?.sizeBytes === "number") {
      // Only send size counters. Other diagnostics may contain document information.
      const { sizeBytes, maxDocumentBytes, maxRangeBytes } = details;
      if (typeof maxDocumentBytes === "number") {
        this.postMessage({
          id,
          ok: false,
          code,
          message,
          details: { sizeBytes, maxDocumentBytes },
        });
        return;
      }
      if (typeof maxRangeBytes === "number") {
        this.postMessage({ id, ok: false, code, message, details: { sizeBytes, maxRangeBytes } });
        return;
      }
    }
    if (code === "PAGE_OPERATION_FAILED" && details?.requiresAllowBreakingSignatures === "true") {
      this.postMessage({
        id,
        ok: false,
        code,
        message,
        details: { requiresAllowBreakingSignatures: "true" },
      });
      return;
    }
    if (code === "PAGE_OPERATION_FAILED" && details?.requiresOwnerPasswordDecision === "true") {
      this.postMessage({
        id,
        ok: false,
        code,
        message,
        details: {
          requiresOwnerPasswordDecision: "true",
          algorithm: String(details.algorithm ?? "aes-256"),
          permissionFlags: String(details.permissionFlags ?? "-4"),
          hasRestrictions: String(details.hasRestrictions ?? "false"),
        },
      });
      return;
    }
    this.postMessage({ id, ok: false, code, message });
  }

  // Emscripten can call onAbort outside a request, or while multiple requests overlap.
  readonly onAbort = (): void => {
    const id = this.requests.size === 1 ? this.requests.values().next().value : 0;
    this.abort(id ?? 0);
  };

  private abort(id: number): void {
    if (this.failure) return;
    this.failure = new VellumError("PDF_WORKER_ABORTED", "PDF WASM stopped. Reopen the document.");
    this.send({ id, ok: false, code: this.failure.code, message: this.failure.message });
  }

  assertActive(): void {
    if (this.failure) throw this.failure;
  }

  /** Catch traps before cleanup or fallback handlers can re-enter an aborted module.
   * Resolve properties lazily because Emscripten replaces exports and heap views at runtime.
   */
  protect<T extends object>(module: T): T {
    const calls = new WeakMap<object, (...args: unknown[]) => unknown>();
    return new Proxy(module, {
      get: (target, key) => {
        this.assertActive();
        const member = Reflect.get(target, key);
        if (typeof member !== "function") return member;
        const cached = calls.get(member);
        if (cached) return cached;
        const call = (...args: unknown[]) => {
          this.assertActive();
          try {
            const result = Reflect.apply(member, target, args);
            this.assertActive();
            return result;
          } catch (error) {
            if (isWasmTrap(error)) this.onAbort();
            throw error;
          }
        };
        calls.set(member, call);
        return call;
      },
    });
  }
}
