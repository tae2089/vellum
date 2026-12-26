import { afterEach, describe, expect, it, vi } from "vitest";
import type { PdfiumModuleConfig } from "../src/worker/pdfium-types.js";
import type { WorkerRequest, WorkerResponse } from "../src/worker/protocol.js";

// Keep the real Worker request dispatch, runtime and loader, with two JS-only module factories.
const fixtures = vi.hoisted(() => ({
  pdfium: vi.fn<(config: PdfiumModuleConfig) => void>(),
  core: vi.fn<(config: { onAbort: () => void }) => Promise<unknown>>(),
}));

vi.mock("/mock-pdf/pdfium.mjs", () => ({ default: fixtures.pdfium }));
vi.mock("/mock-pdf/vellum_core.mjs", () => ({ default: fixtures.core }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function startWorker() {
  const scope = Object.assign(new EventTarget(), {
    onmessage: null as ((event: { data: WorkerRequest }) => void) | null,
    postMessage: vi.fn<(response: WorkerResponse) => void>(),
  });
  vi.stubGlobal("self", scope);
  const init = vi.fn();
  fixtures.pdfium.mockReset().mockImplementation((config) => {
    // biome-ignore lint/style/useNamingConvention: Emscripten export name
    Object.assign(config, { _FPDF_InitLibrary: init });
    queueMicrotask(config.onRuntimeInitialized);
  });
  fixtures.core.mockReset().mockResolvedValue({
    // biome-ignore lint/style/useNamingConvention: Emscripten export name
    _vellum_rs_version: () => 0,
  });
  await import("../src/worker/pdf-worker.js");
  const { PdfiumRuntime } = await import("../src/worker/pdfium-runtime.js");
  const { VellumError } = await import("../src/errors.js");
  const send = (data: WorkerRequest) => scope.onmessage?.({ data });
  function call(request: WorkerRequest) {
    return new Promise<WorkerResponse>((resolve) => {
      scope.postMessage.mockImplementationOnce(resolve);
      send(request);
    });
  }
  function unhandled(reason: unknown) {
    const event = Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason });
    scope.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {
    send,
    call,
    unhandled,
    init,
    post: scope.postMessage,
    runtime: PdfiumRuntime.prototype,
    errorType: VellumError,
  };
}

const initRequest = { id: 1, type: "init", wasmBaseUrl: "/mock-pdf" } as const;
const render = {
  id: 2,
  type: "render",
  pageIndex: 0,
  pixelWidth: 1,
  pixelHeight: 1,
  rotation: 0,
} as const;
const fatal = (id: number) => ({
  id,
  ok: false,
  code: "PDF_WORKER_ABORTED",
  message: expect.not.stringContaining("fixture detail"),
});

describe("PDF Worker abort handling (#1710)", () => {
  it.each([false, true])(
    "retires the Worker on a synthetic RuntimeError (wrapped=%s)",
    async (wrapped) => {
      const { call, send, post, runtime, errorType: VellumError } = await startWorker();
      const trap = new WebAssembly.RuntimeError("fixture detail");
      const task = vi.spyOn(runtime, "renderPage").mockImplementation(() => {
        if (wrapped) {
          throw new VellumError("RENDER_FAILED", "Wrapped failure", {
            cause: new Error("Nested", { cause: trap }),
          });
        }
        throw trap;
      });
      expect(await call(render)).toEqual(fatal(render.id));
      send({ ...render, id: 3 });
      send(initRequest);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(task).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledOnce();
      expect(fixtures.pdfium).not.toHaveBeenCalled();
    },
  );

  it("keeps ordinary document errors and permits the next request", async () => {
    const { call, runtime, errorType: VellumError } = await startWorker();
    const cause = new Error("RuntimeError: abort");
    cause.cause = cause;
    vi.spyOn(runtime, "renderPage")
      .mockImplementationOnce(() => {
        throw new VellumError("INVALID_PAGE_INDEX", "Invalid page", { cause });
      })
      .mockReturnValueOnce(new ArrayBuffer(4));
    expect(await call(render)).toEqual({
      id: 2,
      ok: false,
      code: "INVALID_PAGE_INDEX",
      message: "Invalid page",
    });
    expect(await call({ ...render, id: 3 })).toMatchObject({ id: 3, ok: true, type: "render" });
  });

  it.each(["pdfium", "core"] as const)(
    "forwards a late %s abort once, without a request ID",
    async (name) => {
      const { call, init, post } = await startWorker();
      expect(await call(initRequest)).toMatchObject({ id: 1, ok: true, type: "init" });
      expect(init).toHaveBeenCalledOnce();
      const options = fixtures[name].mock.calls[0][0];
      options.onAbort("fixture detail");
      options.onAbort("fixture detail");
      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls[1][0]).toEqual(fatal(0));
    },
  );

  it("reports an initialization abort even when the factory also rejects", async () => {
    const { call, init, post } = await startWorker();
    fixtures.pdfium.mockImplementationOnce((config) => {
      config.onAbort("fixture detail");
      throw new WebAssembly.RuntimeError("fixture detail");
    });
    expect(await call(initRequest)).toEqual(fatal(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(init).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledOnce();
  });

  it("recognizes a trap in the async PDFium initialization callback", async () => {
    const { call, init, post } = await startWorker();
    init.mockImplementationOnce(() => {
      throw new WebAssembly.RuntimeError("fixture detail");
    });
    expect(await call(initRequest)).toEqual(fatal(1));
    expect(post).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "handles an unreturned PDFium initialization rejection once (wrapped=%s)",
    async (wrapped) => {
      const { call, post, unhandled } = await startWorker();
      // The factory returns before its internal initialization promise settles.
      const started = new Promise<PdfiumModuleConfig>((resolve) => {
        fixtures.pdfium.mockImplementationOnce(resolve);
      });
      const pending = call(initRequest);
      const config = await started;
      const trap = new WebAssembly.RuntimeError("fixture detail");
      const reason = wrapped ? new Error("Initialization failed", { cause: trap }) : trap;
      expect(unhandled(reason)).toBe(true);
      expect(await pending).toEqual(fatal(initRequest.id));
      config.onAbort("fixture detail");
      expect(unhandled(trap)).toBe(true);
      expect(post).toHaveBeenCalledOnce();
    },
  );

  it("leaves unrelated unhandled rejections visible and the Worker usable", async () => {
    const { call, post, unhandled } = await startWorker();
    const ordinary = new Error("WebAssembly.RuntimeError: fixture detail");
    ordinary.name = "RuntimeError";
    ordinary.cause = ordinary;
    expect(unhandled(ordinary)).toBe(false);
    expect(unhandled(ordinary.message)).toBe(false);
    expect(unhandled(new WebAssembly.CompileError())).toBe(false);
    expect(post).not.toHaveBeenCalled();
    expect(await call(initRequest)).toMatchObject({ id: 1, ok: true, type: "init" });
  });

  it("ignores a late search result when a concurrent request reports a trap", async () => {
    const { call, send, runtime, post } = await startWorker();
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.spyOn(runtime, "search").mockImplementationOnce(async (query) => {
      started();
      await pending;
      return { query, matches: [] };
    });
    vi.spyOn(runtime, "renderPage").mockImplementationOnce(() => {
      throw new WebAssembly.RuntimeError("fixture detail");
    });
    send({ id: 1, type: "search", query: "fixture" });
    await ready;
    expect(await call(render)).toEqual(fatal(render.id));
    complete();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(post).toHaveBeenCalledOnce();
  });

  it("blocks retained exports and late results after a trap even if a helper catches it", async () => {
    const { PdfWorkerGuard } = await import("../src/worker/pdf-worker-guard.js");
    const post = vi.fn();
    const guard = new PdfWorkerGuard(post);
    const cleanup = vi.fn();
    const pdfium = guard.protect({
      render() {
        throw new WebAssembly.RuntimeError("fixture detail");
      },
      cleanup,
    });
    const core = guard.protect({ cleanup });
    const retained = core.cleanup;
    guard.begin(7);
    expect(() => pdfium.render()).toThrow(WebAssembly.RuntimeError);
    expect(() => pdfium.cleanup()).toThrowError(
      expect.objectContaining({ code: "PDF_WORKER_ABORTED" }),
    );
    expect(retained).toThrowError(expect.objectContaining({ code: "PDF_WORKER_ABORTED" }));
    expect(cleanup).not.toHaveBeenCalled();
    guard.postMessage({ id: 7, ok: true, type: "close" });
    guard.reportError(7, new Error("late"));
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0][0]).toEqual(fatal(7));
  });
});
