import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import { ProgressivePdfLoader } from "../src/progressive-pdf-loader.js";
import * as availability from "../src/worker/pdfium-avail.js";
import { ProgressivePdfSession } from "../src/worker/pdfium-progressive.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const waiting = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  let enter!: () => void;
  const entered = new Promise<void>((ok) => {
    enter = ok;
  });
  return {
    entered,
    resolve,
    reject,
    wait: () => {
      enter();
      return waiting;
    },
  };
}

const chunkSize = 4096;
const data = new Uint8Array(2 * chunkSize);
data.set(new TextEncoder().encode("%PDF-1.7\n"));
const closed = { code: "DOCUMENT_NOT_LOADED" };

function partial(start: number, source = data) {
  const end = Math.min(source.length, start + chunkSize);
  return new Response(source.slice(start, end), {
    status: 206,
    headers: { "content-range": `bytes ${start}-${end - 1}/${source.length}`, etag: '"A"' },
  });
}

function fixture(source = data) {
  const nextRange = vi.fn(async () => partial(chunkSize, source));
  const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "HEAD") {
      return new Response(null, {
        headers: { "accept-ranges": "bytes", "content-length": String(source.length), etag: '"A"' },
      });
    }
    const range = new Headers(init?.headers).get("range");
    if (range === "bytes=0-4095") return partial(0, source);
    expect(range).toBe("bytes=4096-8191");
    return nextRange();
  });
  const avail = {
    availHandle: 3,
    checkDocAvail: vi.fn(() => true),
    getDocument: vi.fn(() => 7),
    checkPageAvail: vi.fn((_page: number) => false),
    drainRequestedSegments: vi.fn(() => [{ start: chunkSize, end: data.length }]),
    isLinearized: vi.fn(() => true),
    getFirstPageNum: () => 0,
    destroy: vi.fn(),
  };
  vi.spyOn(availability, "createPdfiumAvailSession").mockReturnValue(avail);
  const clear = vi.spyOn(ProgressivePdfLoader.prototype, "clear");
  const open = () =>
    ProgressivePdfSession.open({} as PdfiumModule, {
      url: "https://example.test/sample.pdf",
      fileName: "sample.pdf",
      chunkSize,
      fetchImpl,
    });
  const start = async () => {
    const result = await open();
    if (!result.ok) throw new Error("Expected a progressive session");
    return result.session;
  };
  return { avail, clear, fetchImpl, nextRange, open, start };
}

describe("Progressive PDF editions (#1201)", () => {
  const replacement = () => new Response(data.slice().fill(66), { headers: { etag: '"B"' } });

  it("does not show a replacement to the original availability session during open", async () => {
    const { avail, nextRange, open } = fixture();
    avail.checkDocAvail.mockReturnValueOnce(false);
    nextRange.mockResolvedValueOnce(replacement());
    await expect(open()).resolves.toEqual({ ok: false, fallbackBytes: data.slice().fill(66) });
    expect(avail.checkDocAvail).toHaveBeenCalledOnce();
    expect(avail.getDocument).not.toHaveBeenCalled();
    expect(avail.destroy).toHaveBeenCalledOnce();
  });

  it("keeps an open document on its own edition after a changed HTTP 200", async () => {
    const { avail, nextRange, start } = fixture();
    const session = await start();
    nextRange.mockResolvedValueOnce(replacement());
    await expect(session.ensurePageAvail(1)).rejects.toMatchObject({ code: "FETCH_FAILED" });
    avail.checkPageAvail.mockReturnValueOnce(true);
    await expect(session.ensurePageAvail(0)).resolves.toBe(true);
    await expect(session.materializeFullBytes()).resolves.toEqual(data);
    session.destroy();
  });
});

describe("Progressive PDF cache limits (#1151)", () => {
  it.each([1, 2])("signals 33 hinted chunks without fetching them (stride %i)", async (stride) => {
    // Even the final one-byte range occupies a whole cache slot.
    const source = new Uint8Array(32 * stride * chunkSize + 1);
    source.set(data);
    const { avail, start, fetchImpl } = fixture(source);
    const session = await start();
    const requests = fetchImpl.mock.calls.length;
    const read = vi.spyOn(ProgressivePdfLoader.prototype, "fetchRange");
    const full = vi.spyOn(ProgressivePdfLoader.prototype, "materializeAll");
    avail.drainRequestedSegments.mockReturnValue(
      Array.from({ length: 33 }, (_, i) => {
        const offset = i * stride * chunkSize;
        return { start: offset, end: offset + 1 };
      }),
    );
    await expect(session.pageAvailability(2)).resolves.toBe("reload");
    avail.checkPageAvail.mockReturnValueOnce(true);
    await expect(session.ensurePageAvail(0)).resolves.toBe(true);
    expect(avail.checkPageAvail.mock.calls).toEqual([[2], [0]]);
    expect(read).not.toHaveBeenCalled();
    expect(full).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(requests);
    session.destroy();
  });

  it("hands repeated hints on a 33-chunk file to the Worker after one range read", async () => {
    const source = new Uint8Array(33 * chunkSize);
    source.set(data);
    const { avail, start, nextRange } = fixture(source);
    const session = await start();
    const read = vi.spyOn(ProgressivePdfLoader.prototype, "fetchRange");
    const full = vi.spyOn(ProgressivePdfLoader.prototype, "materializeAll");
    await expect(session.pageAvailability(2)).resolves.toBe("reload");
    avail.checkPageAvail.mockReturnValueOnce(true);
    await expect(session.ensurePageAvail(0)).resolves.toBe(true);
    expect(avail.drainRequestedSegments).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledExactlyOnceWith(chunkSize, chunkSize);
    expect(nextRange).toHaveBeenCalledOnce();
    expect(full).not.toHaveBeenCalled();
    session.destroy();
  });

  it("keeps an exact 32-chunk hint progressive on a larger file", async () => {
    const source = new Uint8Array(33 * chunkSize);
    source.set(data);
    const { avail, start } = fixture(source);
    const session = await start();
    avail.checkPageAvail.mockReturnValueOnce(false).mockReturnValueOnce(true);
    avail.drainRequestedSegments.mockReturnValue([{ start: chunkSize, end: source.length }]);
    const read = vi
      .spyOn(ProgressivePdfLoader.prototype, "fetchRange")
      .mockResolvedValueOnce(source.subarray(chunkSize));
    const full = vi.spyOn(ProgressivePdfLoader.prototype, "materializeAll");
    await expect(session.ensurePageAvail(2)).resolves.toBe(true);
    expect(read).toHaveBeenCalledExactlyOnceWith(chunkSize, 32 * chunkSize);
    expect(full).not.toHaveBeenCalled();
    session.destroy();
  });
});

describe("Progressive PDF session lifetime (#1590)", () => {
  it("does not publish readiness after the session closes in the same task", async () => {
    const { start } = fixture();
    const session = await start();
    vi.spyOn(session, "pageAvailability").mockResolvedValueOnce(true);
    const ready = session.ensurePageAvail(0);
    session.destroy();
    await expect(ready).resolves.toBe(false);
  });

  it.each([206, 200])("stops an in-flight HTTP %i response on destroy", async (status) => {
    const { avail, clear, fetchImpl, nextRange, start } = fixture();
    const session = await start();
    const response = gate<Response>();
    nextRange.mockImplementationOnce(response.wait);
    const pending = session.ensurePageAvail(1);
    await response.entered;
    const requests = fetchImpl.mock.calls.length;
    session.destroy();
    session.destroy();
    response.resolve(
      status === 206 ? partial(chunkSize) : new Response(data, { headers: { etag: '"A"' } }),
    );
    await expect(pending).resolves.toBe(false);
    await expect(session.ensurePageAvail(1)).resolves.toBe(false);
    await expect(session.materializeFullBytes()).rejects.toMatchObject(closed);
    expect(session.getStats()).toMatchObject({ active: false, loadedBytes: 0, totalBytes: 0 });
    expect(avail.checkPageAvail).toHaveBeenCalledTimes(1);
    expect(avail.drainRequestedSegments).toHaveBeenCalledTimes(1);
    expect(avail.isLinearized).not.toHaveBeenCalled();
    expect(avail.destroy).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(requests);
  });

  it("drops a successful range already on its way back from the loader", async () => {
    const { avail, start } = fixture();
    const session = await start();
    const range = gate<Uint8Array>();
    vi.spyOn(ProgressivePdfLoader.prototype, "fetchRange").mockImplementationOnce(range.wait);
    const pending = session.ensurePageAvail(1);
    await range.entered;
    session.destroy();
    const state = vi.spyOn(ProgressivePdfLoader.prototype, "getState");
    const stats = vi.spyOn(ProgressivePdfLoader.prototype, "getStats");
    range.resolve(data.slice(chunkSize));
    await expect(pending).resolves.toBe(false);
    expect(session.getStats().active).toBe(false);
    expect(state).not.toHaveBeenCalled();
    expect(stats).not.toHaveBeenCalled();
    expect(avail.checkPageAvail).toHaveBeenCalledTimes(1);
  });

  it.each(["resolve", "reject"])(
    "does not recheck a page after repeated range hints led to a delayed full read (%s)",
    async (outcome) => {
      const { avail, start } = fixture();
      const session = await start();
      const full = gate<Uint8Array>();
      const read = vi
        .spyOn(ProgressivePdfLoader.prototype, "materializeAll")
        .mockImplementationOnce(full.wait);
      const pending = session.ensurePageAvail(1);
      await full.entered;
      expect(avail.checkPageAvail).toHaveBeenCalledTimes(2);
      session.destroy();
      if (outcome === "resolve") full.resolve(data);
      else full.reject(new VellumError("FETCH_FAILED", "Cancelled"));
      await expect(pending).resolves.toBe(false);
      expect(avail.checkPageAvail).toHaveBeenCalledTimes(2);
      expect(avail.drainRequestedSegments).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["resolve", "reject"])(
    "refuses materialization after closing, including delayed completion (%s)",
    async (outcome) => {
      const { start } = fixture();
      const session = await start();
      const full = gate<Uint8Array>();
      const read = vi
        .spyOn(ProgressivePdfLoader.prototype, "materializeAll")
        .mockImplementationOnce(full.wait);
      const pending = session.materializeFullBytes();
      await full.entered;
      session.destroy();
      if (outcome === "resolve") full.resolve(data);
      else full.reject(new VellumError("FETCH_FAILED", "Cancelled"));
      await expect(pending).rejects.toMatchObject(closed);
      await expect(session.materializeFullBytes()).rejects.toMatchObject(closed);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves a live session's errors, retry, page readiness and full bytes", async () => {
    const { avail, nextRange, start } = fixture();
    const session = await start();
    const error = new VellumError("FETCH_FAILED", "Unavailable");
    nextRange.mockRejectedValueOnce(error);
    await expect(session.ensurePageAvail(1)).rejects.toBe(error);
    avail.checkPageAvail.mockReturnValueOnce(false).mockReturnValueOnce(true);
    await expect(session.ensurePageAvail(1)).resolves.toBe(true);
    await expect(session.materializeFullBytes()).resolves.toEqual(data);
    expect(session.getStats()).toMatchObject({ active: true, loadedBytes: data.length });
    expect(avail.destroy).not.toHaveBeenCalled();
    session.destroy();
  });

  it("does not publish readiness resolved just before close", async () => {
    const { avail, start } = fixture();
    const session = await start();
    avail.checkPageAvail.mockReturnValueOnce(true);
    const pending = session.ensurePageAvail(0);
    session.destroy();
    await expect(pending).resolves.toBe(false);
    expect(avail.drainRequestedSegments).not.toHaveBeenCalled();
  });

  it("clears the loader even when releasing availability callbacks throws", async () => {
    const { avail, clear, start } = fixture();
    const session = await start();
    const releaseError = new Error("Release interrupted");
    avail.destroy.mockImplementationOnce(() => {
      throw releaseError;
    });
    expect(() => session.destroy()).toThrow(releaseError);
    session.destroy();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(avail.destroy).toHaveBeenCalledTimes(1);
    await expect(session.ensurePageAvail(0)).resolves.toBe(false);
  });

  it.each(["document", "fallback"])(
    "releases an uncommitted session on %s failure",
    async (step) => {
      const { avail, clear, nextRange, open } = fixture();
      const failure = new VellumError("FETCH_FAILED", "Unavailable");
      if (step === "document") avail.checkDocAvail.mockReturnValue(false);
      else avail.getDocument.mockReturnValue(0);
      nextRange.mockRejectedValueOnce(failure);
      await expect(open()).rejects.toBe(failure);
      expect(avail.destroy).toHaveBeenCalledTimes(1);
      expect(clear).toHaveBeenCalledTimes(1);
    },
  );

  it("retains fallback bytes after releasing an uncommitted session", async () => {
    const { avail, clear, open } = fixture();
    avail.getDocument.mockReturnValue(0);
    await expect(open()).resolves.toEqual({ ok: false, fallbackBytes: data });
    expect(avail.destroy).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
