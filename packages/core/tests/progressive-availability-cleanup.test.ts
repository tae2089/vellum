import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import { ProgressivePdfLoader } from "../src/progressive-pdf-loader.js";
import { createPdfiumAvailSession } from "../src/worker/pdfium-avail.js";
import { ProgressivePdfSession } from "../src/worker/pdfium-progressive.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const source = {
  fileLength: 8192,
  isRangeAvailable: () => true,
  readCachedSlice: () => null,
};

const fetchImpl: typeof fetch = async (_input, init) => {
  const etag = '"first"';
  if (init?.method === "HEAD") {
    return new Response(null, {
      headers: { "accept-ranges": "bytes", "content-length": "8192", etag },
    });
  }
  const first = new Uint8Array(4096);
  first.set(new TextEncoder().encode("%PDF-1.7\n"));
  return new Response(first, {
    status: 206,
    headers: { "content-range": "bytes 0-4095/8192", etag },
  });
};

// biome-ignore-start lint/style/useNamingConvention: PDFium/Emscripten ABI mocks
function fixture(failAt = 0, throwOnFailure = false) {
  const heap = new Uint8Array(1024).fill(0xaa);
  let attempt = 0;
  const acquired: string[] = [];
  const released: string[] = [];
  function acquire(kind: string) {
    attempt++;
    if (attempt === failAt) {
      if (throwOnFailure) throw new Error("Mock setup failure");
      return 0;
    }
    const id = 32 * attempt;
    acquired.push(`${kind} ${id}`);
    return id;
  }
  const mod = {
    HEAP32: new Int32Array(heap.buffer),
    HEAPU8: heap,
    addFunction: vi.fn(() => acquire("callback")),
    removeFunction: vi.fn((index: number) => released.push(`callback ${index}`)),
    _malloc: vi.fn(() => acquire("buffer")),
    _free: vi.fn((ptr: number) => released.push(`buffer ${ptr}`)),
    _FPDFAvail_Create: vi.fn(() => acquire("handle")),
    _FPDFAvail_Destroy: vi.fn((handle: number) => released.push(`handle ${handle}`)),
    _FPDFAvail_IsLinearized: () => 1,
    _FPDFAvail_IsDocAvail: vi.fn(() => 1),
    _FPDFAvail_IsPageAvail: vi.fn(() => 1),
    _FPDFAvail_GetFirstPageNum: () => 0,
    _FPDFAvail_GetDocument: vi.fn(() => 23),
  };
  const pdfium = mod as unknown as PdfiumModule;
  const open = (fileName = "first.pdf") =>
    ProgressivePdfSession.open(pdfium, {
      url: `https://example.test/${fileName}`,
      fileName,
      password: "fixture",
      chunkSize: 4096,
      fetchImpl,
    });
  function verify(expected: number) {
    expect(acquired).toHaveLength(expected);
    expect(released).toEqual([...acquired].reverse());
    expect(heap.slice(0, 16)).toEqual(new Uint8Array(16).fill(0xaa));
    acquired.length = 0;
    released.length = 0;
  }
  async function retry() {
    const result = await open("next.pdf");
    if (!result.ok) throw new Error("Expected progressive open.");
    expect(result.docHandle).toBe(23);
    expect(released).toEqual(acquired.slice(-1)); // Only the temporary buffer.
    await expect(result.session.ensurePageAvail(0)).resolves.toBe(true);
    result.session.destroy();
    result.session.destroy();
    verify(8);
  }
  return { pdfium, mod, open, verify, retry };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PDFium availability setup and rollback (#1350)", () => {
  it.each([
    { step: "IsDataAvail", at: 1, code: "DOCUMENT_OPEN_FAILED" },
    { step: "GetBlock", at: 2, code: "DOCUMENT_OPEN_FAILED" },
    { step: "AddSegment", at: 3, code: "DOCUMENT_OPEN_FAILED" },
    { step: "FX_FILEAVAIL", at: 4, code: "RENDER_FAILED" },
    { step: "FPDF_FILEACCESS", at: 5, code: "RENDER_FAILED" },
    { step: "FX_DOWNLOADHINTS", at: 6, code: "RENDER_FAILED" },
    { step: "FPDFAvail_Create", at: 7, code: "DOCUMENT_OPEN_FAILED" },
    { step: "temporary input", at: 8, code: "RENDER_FAILED" },
  ])("rolls back a null $step result before reopening", async ({ at, code }) => {
    const { mod, open, verify, retry } = fixture(at);
    const clear = vi.spyOn(ProgressivePdfLoader.prototype, "clear");
    const full = vi.spyOn(ProgressivePdfLoader.prototype, "materializeAll");
    const opening = open();
    await expect(opening).rejects.toBeInstanceOf(VellumError);
    await expect(opening).rejects.toMatchObject({ code });
    expect(clear).toHaveBeenCalledOnce();
    expect(full).not.toHaveBeenCalled();
    expect(mod._FPDFAvail_Create).toHaveBeenCalledTimes(at >= 7 ? 1 : 0);
    expect(mod._FPDFAvail_Destroy).toHaveBeenCalledTimes(at === 8 ? 1 : 0);
    expect(mod._FPDFAvail_IsDocAvail).toHaveBeenCalledTimes(at === 8 ? 1 : 0);
    expect(mod._FPDFAvail_GetDocument).not.toHaveBeenCalled();
    verify(at - 1);
    await retry();
    expect(clear).toHaveBeenCalledTimes(2);
  });

  it.each([2, 5, 7, 8])("rolls back exceptions at step %i and keeps their cause", async (at) => {
    const { open, verify, retry } = fixture(at, true);
    await expect(open()).rejects.toMatchObject({
      name: "VellumError",
      cause: expect.any(Error),
    });
    verify(at - 1);
    await retry();
  });

  it("releases the temporary input on a heap write or document open exception", async () => {
    const { mod, open, verify, retry } = fixture();
    vi.spyOn(mod.HEAPU8, "set").mockImplementationOnce(() => {
      throw new Error("Mock write failure");
    });
    await expect(open()).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    verify(8);
    mod._FPDFAvail_GetDocument.mockImplementationOnce(() => {
      throw new Error("Mock open failure");
    });
    await expect(open()).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    verify(8);
    await retry();
  });

  it("retains the unsupported-bindings fallback without acquiring any resources", () => {
    const { mod, verify } = fixture();
    const pdfium = { ...mod, _FPDFAvail_Create: undefined } as unknown as PdfiumModule;
    expect(createPdfiumAvailSession(pdfium, source)).toBeNull();
    verify(0);
  });

  it("retains the original allocation error even if rollback reports a second error", async () => {
    const { mod, open, verify, retry } = fixture(6);
    const free = mod._free.getMockImplementation();
    mod._free.mockImplementationOnce((ptr) => {
      free?.(ptr);
      throw new Error("Mock cleanup failure");
    });
    await expect(open()).rejects.toMatchObject({ code: "RENDER_FAILED" });
    verify(5);
    await retry();
  });

  it("attempts the remaining releases exactly once even if a native cleanup fails", () => {
    const { mod, pdfium, verify } = fixture();
    const session = createPdfiumAvailSession(pdfium, source);
    const destroy = mod._FPDFAvail_Destroy.getMockImplementation();
    mod._FPDFAvail_Destroy.mockImplementationOnce((handle) => {
      destroy?.(handle);
      throw new Error("Mock cleanup failure");
    });
    expect(() => session?.destroy()).toThrow("Mock cleanup failure");
    session?.destroy();
    verify(7);
  });
});
// biome-ignore-end lint/style/useNamingConvention: PDFium/Emscripten ABI mocks
