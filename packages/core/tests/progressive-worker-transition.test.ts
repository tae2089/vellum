import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumError, type VellumErrorCode } from "../src/errors.js";
import { WorkerProgressiveController } from "../src/worker/pdf-worker-progressive.js";
import {
  ProgressivePdfSession,
  type ProgressivePdfStats,
} from "../src/worker/pdfium-progressive.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";

const firstBytes = new Uint8Array([1, 2, 3, 4]);
const nextBytes = new Uint8Array([5, 6, 7, 8]);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function sessionFixture() {
  const page = deferred<boolean | "reload">();
  const full = deferred<Uint8Array>();
  const materializing = deferred<void>();
  const stats: ProgressivePdfStats = {
    active: true,
    linearized: true,
    totalBytes: firstBytes.length,
    loadedBytes: 1,
    requestCount: 1,
    rangeSupported: true,
    fallbackToFullGet: false,
    firstPageReady: true,
  };
  const session = {
    pageAvailability: vi.fn((_pageIndex: number) => page.promise),
    materializeFullBytes: vi.fn(() => {
      materializing.resolve();
      return full.promise;
    }),
    getStats: () => stats,
    destroy: vi.fn(),
  };
  return { page, full, materializing: materializing.promise, session };
}

async function setup() {
  const ctrl = new WorkerProgressiveController();
  const openSession = vi
    .spyOn(ProgressivePdfSession, "open")
    .mockRejectedValue(new Error("Unexpected open"));
  let id = 0;
  let hasBytes = false;
  const reload = vi.fn((_bytes: Uint8Array) => {
    hasBytes = true;
  });
  const runtime = {
    requirePdfiumModule: () => ({}),
    hasFullDocBytes: () => hasBytes,
    reloadPdfBytesPreservingState: reload,
    openExternalDocHandle: (handle: number) => {
      hasBytes = false;
      return { title: `${handle}.pdf` };
    },
    open: () => {
      hasBytes = true;
      return { title: "fallback.pdf" };
    },
  } as unknown as PdfiumRuntime;

  async function open(fallback = false) {
    const next = sessionFixture();
    const fileName = `${++id}.pdf`;
    openSession.mockResolvedValueOnce(
      fallback
        ? { ok: false, fallbackBytes: nextBytes }
        : { ok: true, docHandle: id, session: next.session as unknown as ProgressivePdfSession },
    );
    const result = await ctrl.handleRequest(
      runtime,
      { id, type: "openProgressive", url: `https://fixture.invalid/${fileName}`, fileName },
      vi.fn(),
    );
    expect(result).toMatchObject({
      id,
      ok: true,
      type: "openProgressive",
      stats: { active: !fallback },
    });
    return next;
  }

  return { ctrl, runtime, reload, open, openSession, first: await open() };
}

function expectFailure(result: PromiseSettledResult<void>, code: VellumErrorCode) {
  if (result.status !== "rejected") throw new Error(`Expected ${code}, but request succeeded`);
  expect(result.reason).toBeInstanceOf(VellumError);
  expect(result.reason.code).toBe(code);
  return result.reason;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("progressive page fallback (#1151)", () => {
  it("resumes concurrent pages after a single cache fallback", async () => {
    const { ctrl, runtime, reload, first } = await setup();
    const current = ctrl.guardRequest("render");
    const pages = Promise.all(
      [1, 2, 3].map(async (page) => {
        await ctrl.ensurePageAvail(page, runtime);
        expect(runtime.hasFullDocBytes()).toBe(true);
      }),
    );
    expect(first.session.materializeFullBytes).not.toHaveBeenCalled();
    first.page.resolve("reload");
    await Promise.race([first.materializing, pages]);
    expect(reload).not.toHaveBeenCalled();
    expect(first.session.destroy).not.toHaveBeenCalled();
    const search = ctrl.maybeMaterialize(runtime, "search");
    first.full.resolve(firstBytes);
    await Promise.all([pages, search]);
    expect(current).not.toThrow();
    await ctrl.ensurePageAvail(4, runtime);
    expect(first.session.pageAvailability).toHaveBeenCalledTimes(3);
    expect(first.session.materializeFullBytes).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledExactlyOnceWith(firstBytes);
    expect(first.session.destroy).toHaveBeenCalledOnce();
    expect(ctrl.hasActiveSession()).toBe(false);
  });

  it.each(["download", "reload"])("allows retry after a failed %s", async (stage) => {
    const { ctrl, runtime, reload, first } = await setup();
    const error = new VellumError("DOCUMENT_OPEN_FAILED", "Reload unavailable");
    if (stage === "reload") {
      reload.mockImplementationOnce(() => {
        throw error;
      });
    }
    const requests = Promise.allSettled([1, 2].map((i) => ctrl.ensurePageAvail(i, runtime)));
    first.page.resolve("reload");
    await Promise.race([first.materializing, requests]);
    expect(first.session.materializeFullBytes).toHaveBeenCalledOnce();
    if (stage === "download") first.full.reject(new Error("Interrupted"));
    else first.full.resolve(firstBytes);
    const code = stage === "download" ? "FETCH_FAILED" : error.code;
    for (const result of await requests) expectFailure(result, code);
    expect(first.session.materializeFullBytes).toHaveBeenCalledOnce();
    expect(first.session.destroy).not.toHaveBeenCalled();
    expect(ctrl.hasActiveSession()).toBe(true);
    expect(runtime.hasFullDocBytes()).toBe(false);
    first.session.pageAvailability.mockResolvedValueOnce(true);
    await ctrl.ensurePageAvail(0, runtime);
    expect(first.session.materializeFullBytes).toHaveBeenCalledOnce();
    first.session.materializeFullBytes.mockResolvedValueOnce(firstBytes);
    await ctrl.ensurePageAvail(2, runtime);
    expect(first.session.materializeFullBytes).toHaveBeenCalledTimes(2);
    expect(runtime.hasFullDocBytes()).toBe(true);
    expect(first.session.destroy).toHaveBeenCalledOnce();
  });

  it("never reloads the old page bytes over a replacement", async () => {
    const { ctrl, runtime, reload, open, first } = await setup();
    const stale = Promise.allSettled([ctrl.ensurePageAvail(1, runtime)]);
    first.page.resolve("reload");
    await Promise.race([first.materializing, stale]);
    expect(first.session.materializeFullBytes).toHaveBeenCalledOnce();
    const next = await open();
    expectFailure((await stale)[0], "DOCUMENT_NOT_LOADED");
    first.full.resolve(firstBytes);
    next.page.resolve(true);
    await ctrl.ensurePageAvail(1, runtime);
    expect(next.session.pageAvailability).toHaveBeenCalledExactlyOnceWith(1);
    expect(next.session.materializeFullBytes).not.toHaveBeenCalled();
    expect(next.session.destroy).not.toHaveBeenCalled();
    expect(first.session.destroy).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("progressive PDF worker transitions (#1590, #1591)", () => {
  it.each(["unavailable", "rejected"])(
    "resumes a pending page after createFormField loads the same document (%s range)",
    async (outcome) => {
      const { ctrl, runtime, reload, first } = await setup();
      const page = ctrl.ensurePageAvail(1, runtime);
      expect(first.session.pageAvailability).toHaveBeenCalledWith(1);
      const creating = ctrl.maybeMaterialize(runtime, "createFormField");
      first.full.resolve(firstBytes);
      await creating;
      expect(reload).toHaveBeenCalledExactlyOnceWith(firstBytes);
      expect(first.session.destroy).toHaveBeenCalledTimes(1);
      expect(reload.mock.invocationCallOrder[0]).toBeLessThan(
        first.session.destroy.mock.invocationCallOrder[0],
      );
      expect(ctrl.getStats()).toBeNull();
      // The range may never complete. The full document must unblock this page independently.
      await expect(page).resolves.toBeUndefined();
      if (outcome === "rejected") first.page.reject(new Error("Range closed"));
      else first.page.resolve(false);
      await ctrl.ensurePageAvail(2, runtime);
      expect(first.session.pageAvailability).toHaveBeenCalledTimes(1);
    },
  );

  it("shares one download and reload across concurrent form, search and explicit requests", async () => {
    const { ctrl, runtime, reload, first } = await setup();
    const operations = [
      ctrl.maybeMaterialize(runtime, "search"),
      ctrl.maybeMaterialize(runtime, "createFormField"),
      ctrl.maybeMaterialize(runtime, "setFormFieldValue"),
      ctrl.materializeIntoRuntime(runtime),
    ];
    const waiting = Promise.all(
      operations.map(async (operation) => {
        await operation;
        expect(runtime.hasFullDocBytes()).toBe(true);
      }),
    );
    await Promise.resolve();
    expect(first.session.materializeFullBytes).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    first.full.resolve(firstBytes);
    await waiting;
    await ctrl.maybeMaterialize(runtime, "saveDocument");
    expect(first.session.materializeFullBytes).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledExactlyOnceWith(firstBytes);
    expect(first.session.destroy).toHaveBeenCalledTimes(1);
  });

  it("still reports an unavailable page while the original session is active", async () => {
    const { ctrl, runtime, first } = await setup();
    await ctrl.maybeMaterialize(runtime, "getPageText");
    const pending = Promise.allSettled([ctrl.ensurePageAvail(1, runtime)]);
    first.page.resolve(false);
    expectFailure((await pending)[0], "RENDER_FAILED");
    expect(first.session.materializeFullBytes).not.toHaveBeenCalled();
    expect(ctrl.hasActiveSession()).toBe(true);
  });

  it.each(["close", "new session", "full fallback"])(
    "rejects late page readiness after %s",
    async (change) => {
      const { ctrl, runtime, first, open } = await setup();
      const pending = Promise.allSettled([ctrl.ensurePageAvail(1, runtime)]);
      if (change === "close") ctrl.close();
      else await open(change === "full fallback");
      expectFailure((await pending)[0], "DOCUMENT_NOT_LOADED");
      first.page.resolve(true);
      expect(first.session.destroy).toHaveBeenCalledTimes(1);
    },
  );

  it("releases a rejected external session and leaves previous page requests active", async () => {
    const { ctrl, runtime, first, openSession } = await setup();
    const pending = ctrl.ensurePageAvail(1, runtime);
    const next = sessionFixture();
    openSession.mockResolvedValueOnce({
      ok: true,
      docHandle: 2,
      session: next.session as unknown as ProgressivePdfSession,
    });
    vi.spyOn(runtime, "openExternalDocHandle").mockImplementationOnce(() => {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Metadata unavailable");
    });
    await expect(
      ctrl.handleRequest(
        runtime,
        { id: 2, type: "openProgressive", url: "https://fixture.invalid/2.pdf", fileName: "2.pdf" },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    expect(next.session.destroy).toHaveBeenCalledOnce();
    expect(first.session.destroy).not.toHaveBeenCalled();
    first.page.resolve(true);
    await expect(pending).resolves.toBeUndefined();
  });

  it("checks document identity before using a ready page even after a full reload", async () => {
    const { ctrl, runtime, first } = await setup();
    const current = ctrl.guardRequest("render");
    const page = ctrl.ensurePageAvail(1, runtime);
    first.full.resolve(firstBytes);
    await ctrl.maybeMaterialize(runtime, "createFormField");
    await page;
    expect(current).not.toThrow();
    ctrl.close();
    first.page.resolve(true);
    expect(current).toThrowError(expect.objectContaining({ code: "DOCUMENT_NOT_LOADED" }));
  });

  it("keeps pending reads and edits valid when the replacement fails to open", async () => {
    const { ctrl, runtime, first, openSession, reload } = await setup();
    const current = ctrl.guardRequest("createFormField");
    const page = ctrl.ensurePageAvail(1, runtime);
    const editing = ctrl.maybeMaterialize(runtime, "createFormField");
    const failure = new VellumError("DOCUMENT_OPEN_FAILED", "Replacement unavailable");
    openSession.mockRejectedValueOnce(failure);
    const opened = vi.fn();
    const request = {
      id: 2,
      type: "openProgressive" as const,
      url: "https://fixture.invalid/2.pdf",
      fileName: "2.pdf",
    };
    await expect(ctrl.handleRequest(runtime, request, opened)).rejects.toBe(failure);
    expect(opened).not.toHaveBeenCalled();
    expect(first.session.destroy).not.toHaveBeenCalled();
    first.page.resolve(true);
    await page;
    first.full.resolve(firstBytes);
    await editing;
    expect(current).not.toThrow();
    expect(reload).toHaveBeenCalledExactlyOnceWith(firstBytes);
  });

  it.each(["success", "failure"])(
    "discards late page and download results after replacement (%s) without clearing the new request",
    async (outcome) => {
      const { ctrl, runtime, reload, first, open } = await setup();
      const stale = Promise.allSettled([
        ctrl.ensurePageAvail(1, runtime),
        ctrl.maybeMaterialize(runtime, "saveDocument"),
        ctrl.maybeMaterialize(runtime, "createFormField"),
      ]);
      const next = await open();
      const current = ctrl.maybeMaterialize(runtime, "search");
      if (outcome === "failure") {
        first.page.reject(new Error("Previous range failed"));
        first.full.reject(new Error("Previous download failed"));
      } else {
        first.page.resolve(false);
        first.full.resolve(firstBytes);
      }
      for (const result of await stale) expectFailure(result, "DOCUMENT_NOT_LOADED");
      expect(reload).not.toHaveBeenCalled();
      expect(first.session.destroy).toHaveBeenCalledTimes(1);
      expect(next.session.destroy).not.toHaveBeenCalled();
      const shared = ctrl.maybeMaterialize(runtime, "createFormField");
      next.full.resolve(nextBytes);
      await Promise.all([current, shared]);
      expect(next.session.materializeFullBytes).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledExactlyOnceWith(nextBytes);
      expect(next.session.destroy).toHaveBeenCalledTimes(1);
    },
  );

  it("does not reload a document closed during a full download", async () => {
    const { ctrl, runtime, reload, first } = await setup();
    const pending = Promise.allSettled([ctrl.materializeIntoRuntime(runtime)]);
    ctrl.close();
    expectFailure((await pending)[0], "DOCUMENT_NOT_LOADED");
    first.full.resolve(firstBytes);
    await Promise.resolve();
    expect(reload).not.toHaveBeenCalled();
    expect(first.session.destroy).toHaveBeenCalledTimes(1);
    expect(ctrl.hasActiveSession()).toBe(false);
  });

  it.each(["network", "SDK", "empty", "truncated"])(
    "reports a shared %s error and allows a fresh download",
    async (failure) => {
      const { ctrl, runtime, reload, first } = await setup();
      const pending = Promise.allSettled([
        ctrl.maybeMaterialize(runtime, "search"),
        ctrl.maybeMaterialize(runtime, "createFormField"),
      ]);
      const sdkError = new VellumError("DOCUMENT_OPEN_FAILED", "Document unavailable");
      if (failure === "network") first.full.reject(new Error("Download interrupted"));
      else if (failure === "SDK") first.full.reject(sdkError);
      else first.full.resolve(firstBytes.slice(0, failure === "empty" ? 0 : 3));
      for (const result of await pending) {
        const error = expectFailure(result, failure === "SDK" ? sdkError.code : "FETCH_FAILED");
        if (failure === "SDK") expect(error).toBe(sdkError);
      }
      expect(first.session.materializeFullBytes).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      expect(first.session.destroy).not.toHaveBeenCalled();
      expect(ctrl.hasActiveSession()).toBe(true);
      first.session.pageAvailability.mockResolvedValueOnce(true);
      await ctrl.ensurePageAvail(0, runtime);
      expect(first.session.materializeFullBytes).toHaveBeenCalledOnce();
      first.session.materializeFullBytes.mockResolvedValueOnce(firstBytes);
      await ctrl.maybeMaterialize(runtime, "createFormField");
      expect(first.session.materializeFullBytes).toHaveBeenCalledTimes(2);
      expect(reload).toHaveBeenCalledExactlyOnceWith(firstBytes);
      expect(first.session.destroy).toHaveBeenCalledTimes(1);
    },
  );
});
