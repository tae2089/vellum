import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProgressivePdfSession } from "../src/worker/pdfium-progressive.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import type { WorkerRequest, WorkerResponse } from "../src/worker/protocol.js";

const first = new Uint8Array([1, 0, 0, 0, 0]);
const second = new Uint8Array([2, 0, 0, 0, 0]);
const options = { includeAnnotations: true };
const handle = 7;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Keep client serialization, Worker dispatch, runtime state and save/export code intact.
function connectWorker() {
  const scope = Object.assign(new EventTarget(), {
    onmessage: null as ((event: { data: WorkerRequest }) => void) | null,
    postMessage: (_data: WorkerResponse) => {},
  });
  class LocalWorker {
    onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
    constructor() {
      scope.postMessage = (data) => this.onmessage?.({ data });
    }
    postMessage(data: WorkerRequest) {
      scope.onmessage?.({ data });
    }
  }
  vi.stubGlobal("self", scope);
  vi.stubGlobal("Worker", LocalWorker);
}

// biome-ignore-start lint/style/useNamingConvention: PDFium and Rust WASM ABI
function mockModules() {
  const heap = new Uint8Array(16384);
  let next = 128;
  const memory = {
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    HEAPF32: new Float32Array(heap.buffer),
    _malloc(size: number) {
      const ptr = next;
      next += Math.ceil(size / 8) * 8;
      return ptr;
    },
    _free: vi.fn(),
  };
  // Bytes encode document id, rotation, field, layer/mask flags and stamp count.
  const state = new Uint8Array(5);
  let write: (...args: number[]) => number;
  const pdfium = {
    ...memory,
    _FPDF_LoadMemDocument: vi.fn((ptr: number) => {
      state.set(heap.subarray(ptr, ptr + state.length));
      return handle; // Reuse the same numeric handle for every open and reload.
    }),
    _FPDF_CloseDocument: vi.fn(),
    _FPDF_GetPageCount: () => 1,
    _FPDF_GetPageSizeByIndex: () => 0,
    _FPDFBookmark_GetFirstChild: () => 0,
    _FPDF_LoadPage: () => 9,
    _FPDF_ClosePage: vi.fn(),
    _FPDFPage_GetRotation: () => state[1],
    _FPDFPage_SetRotation: (_page: number, rotation: number) => {
      state[1] = rotation;
    },
    _FPDFPage_GenerateContent: () => 1,
    _FPDFPage_CountObjects: () => 0,
    _FPDFPageObj_CreateNewRect: () => 13,
    _FPDFPageObj_SetFillColor: () => 1,
    _FPDFPath_SetDrawMode: () => 1,
    _FPDFPage_InsertObject: (_page: number, object: number) => {
      if (object === 13) state[3] |= 2;
    },
    _FPDFDOC_InitFormFillEnvironment: () => 10,
    _FPDFDOC_ExitFormFillEnvironment: vi.fn(),
    _FORM_OnAfterLoadPage: vi.fn(),
    _FORM_OnBeforeClosePage: vi.fn(),
    _FPDFPage_GetAnnotCount: () => 0,
    _FPDFPage_GetAnnot: () => 11,
    _FPDFAnnot_GetRect: () => 0,
    _FPDFAnnot_GetSubtype: () => 20,
    _FPDFAnnot_GetFormFieldType: () => 6,
    _FPDFAnnot_SetStringValue: (annot: number) => {
      if (annot === 11) state[2] = 1;
      return 1;
    },
    _FPDFPage_CreateAnnot: () => {
      state[4]++;
      return 12;
    },
    _FPDFPage_CloseAnnot: vi.fn(),
    _FPDFAnnot_SetRect: () => 1,
    _FPDFAnnot_SetColor: () => 1,
    addFunction: (fn: typeof write) => {
      write = fn;
      return 1;
    },
    removeFunction: vi.fn(),
    _FPDF_SaveAsCopy: vi.fn((_doc: number, writer: number) => {
      heap.set(state, 8);
      state[4] = 0;
      return write(writer, 8, state.length);
    }),
  };
  let store = 0;
  const stamps = new Map<number, unknown[]>();
  const addedIdPtr = 100;
  let addedId = "";
  const core = {
    ...memory,
    _vellum_rs_version: () => 0,
    _vellum_rs_store_create: () => {
      store++;
      stamps.set(store, [
        {
          id: `stamp-${store}`,
          pageIndex: 0,
          rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
          color: { r: 1, g: 2, b: 3, a: 255 },
          kind: { type: "stamp", label: "Fixture", image_data_url: "data:image/png;base64,AA==" },
        },
      ]);
      return store;
    },
    _vellum_rs_store_destroy: (id: number) => stamps.delete(id),
    _vellum_rs_store_add_json(id: number, ptr: number) {
      const stamp = JSON.parse(new TextDecoder().decode(heap.subarray(ptr, heap.indexOf(0, ptr))));
      stamps.get(id)?.push(stamp);
      addedId = stamp.id;
      return addedIdPtr;
    },
    _vellum_rs_store_remap_rotate_page: () => 1,
    _vellum_rs_store_clear: (id: number) => Number(stamps.delete(id)),
    _vellum_rs_store_import_xfdf_with_page_sizes: (
      id: number,
      _body: number,
      _sizes: number,
      replace: number,
    ) => {
      if (replace) stamps.delete(id);
      return 0;
    },
    _vellum_rs_store_export_json: (id: number) => id,
    _vellum_rs_free_string: vi.fn(),
    UTF8ToString(id: number) {
      return id === addedIdPtr ? addedId : JSON.stringify(stamps.get(id) ?? []);
    },
  };
  return { pdfium, core };
}
// biome-ignore-end lint/style/useNamingConvention: PDFium and Rust WASM ABI

async function setup() {
  connectWorker();
  const { pdfium, core } = mockModules();
  const loader = await import("../src/worker/pdfium-loader.js");
  vi.spyOn(loader, "loadPdfiumModule").mockResolvedValue(pdfium as unknown as PdfiumModule);
  vi.spyOn(loader, "loadVellumCoreModule").mockResolvedValue(core as unknown as VellumCoreModule);
  const layers = await import("../src/pdf-layers.js");
  vi.spyOn(layers, "applyPdfLayerVisibility").mockImplementation((bytes) => {
    const updated = bytes.slice();
    updated[3] = 1;
    return updated;
  });
  // Mock 5-byte PDFium stub payloads are not full PDFs; bypass fail-closed trailer inspection here.
  const encryptDetect = await import("../src/pdf-encrypt-detect.js");
  vi.spyOn(encryptDetect, "detectPdfEncryptionState").mockReturnValue("unencrypted");
  const appearance = await import("../src/worker/pdfium-annot-appearance.js");
  const prepare = vi.spyOn(appearance, "prepareAnnotationImages").mockResolvedValue(new Map());
  const saves = await import("../src/worker/pdf-worker-save.js");
  const save = vi.spyOn(saves, "runWorkerSaveDocument");
  const { VellumError } = await import("../src/errors.js");
  await import("../src/worker/pdf-worker.js");
  const { PdfWorkerClient } = await import("../src/worker/worker-client.js");
  const client = new PdfWorkerClient();
  await client.init("/mock-pdf");

  function startSave() {
    return client.saveDocument(options).catch((error: unknown) => error);
  }

  async function delayImages() {
    const entered = deferred<void>();
    const resume = deferred<void>();
    prepare.mockImplementationOnce(async () => {
      entered.resolve();
      await resume.promise;
      return new Map();
    });
    const result = startSave();
    await Promise.race([entered.promise, result]);
    expect(prepare).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: "stamp-1" })]);
    return { result, resume: resume.resolve };
  }

  async function expectCancelled(result: Promise<unknown>, code: string) {
    const error = await result;
    expect(error).toBeInstanceOf(VellumError);
    expect(error).toMatchObject({ code });
    expect(save).not.toHaveBeenCalled();
  }

  async function retry(expected: number[]) {
    await expect(client.saveDocument(options)).resolves.toEqual(new Uint8Array(expected));
    expect(save).toHaveBeenCalledTimes(1);
    await client.close();
    client.dispose();
  }
  return { client, pdfium, prepare, delayImages, startSave, expectCancelled, retry };
}

describe("PDF Worker save order (#1532)", () => {
  it.each(["form", "annotation", "layer", "rotation"])(
    "rejects an outdated save when %s changes on an already dirty PDF",
    async (change) => {
      const { client, pdfium, delayImages, expectCancelled, retry } = await setup();
      await client.open(first, "first.pdf");
      await client.rotatePage(0, 90);
      const pending = await delayImages();
      if (change === "form")
        await expect(client.setFormFieldValue(0, 0, "value")).resolves.toBe(true);
      if (change === "annotation") await expect(client.clearAnnotations()).resolves.toBe(true);
      if (change === "layer") await client.setLayerVisibility([1]);
      if (change === "rotation") await client.rotatePage(0, 90);
      // Layer rewrites may themselves call SaveAsCopy. No additional writes may come from this save.
      const writes = pdfium._FPDF_SaveAsCopy.mock.calls.length;
      pending.resume();
      await expectCancelled(pending.result, "PAGE_OPERATION_FAILED");
      expect(pdfium._FPDF_SaveAsCopy).toHaveBeenCalledTimes(writes);
      const remaining = change === "annotation" ? 0 : 1;
      expect(await client.listAnnotations()).toHaveLength(remaining);
      await retry([
        1,
        change === "rotation" ? 2 : 1,
        Number(change === "form"),
        Number(change === "layer"),
        remaining,
      ]);
    },
  );

  it("validates a same-index move without invalidating the save", async () => {
    const { client, delayImages } = await setup();
    await client.open(first, "first.pdf");
    const pending = await delayImages();
    await expect(client.movePage(1, 1)).rejects.toMatchObject({ code: "INVALID_PAGE_INDEX" });
    await expect(client.movePage(0, 0)).resolves.toMatchObject({ pageCount: 1 });
    pending.resume();
    await expect(pending.result).resolves.toEqual(new Uint8Array([1, 0, 0, 0, 1]));
    await client.close();
    client.dispose();
  });

  it("rejects the old snapshot and exports both stamps after addAnnotation", async () => {
    const { client, delayImages, expectCancelled, retry } = await setup();
    await client.open(first, "first.pdf");
    const [stamp] = await client.listAnnotations();
    const pending = await delayImages();
    await expect(client.addAnnotation({ ...stamp, id: "added" })).resolves.toBe("added");
    pending.resume();
    await expectCancelled(pending.result, "PAGE_OPERATION_FAILED");
    expect(await client.listAnnotations()).toMatchObject([{ id: "stamp-1" }, { id: "added" }]);
    await retry([1, 0, 0, 0, 2]);
  });

  it("rejects a save predating a successful redaction and exports the applied mask on retry", async () => {
    const { client, delayImages, expectCancelled, retry } = await setup();
    await client.open(first, "first.pdf");
    const pending = await delayImages();
    const rect = { x: 0.5, y: 0.6, width: 0.2, height: 0.1 };
    await expect(client.applyRedactions([{ pageIndex: 0, rect }])).resolves.toMatchObject({
      pagesModified: 1,
      appliedRegions: 1,
    });
    pending.resume();
    await expectCancelled(pending.result, "PAGE_OPERATION_FAILED");
    await retry([1, 0, 0, 2, 1]);
  });

  it("treats an empty XFDF replacement that clears the stamp as an edit", async () => {
    const { client, delayImages, expectCancelled, retry } = await setup();
    await client.open(first, "first.pdf");
    const pending = await delayImages();
    await expect(client.importXfdf("<xfdf/>", { mode: "replace" })).resolves.toBe(0);
    pending.resume();
    await expectCancelled(pending.result, "PAGE_OPERATION_FAILED");
    await retry([1, 0, 0, 0, 0]);
  });

  it("allows a concurrent read and empty XFDF merge without discarding the save", async () => {
    const { client, delayImages } = await setup();
    await client.open(first, "first.pdf");
    const pending = await delayImages();
    await expect(client.importXfdf("<xfdf/>", { mode: "merge" })).resolves.toBe(0);
    expect(await client.listAnnotations()).toMatchObject([{ id: "stamp-1" }]);
    pending.resume();
    await expect(pending.result).resolves.toEqual(new Uint8Array([1, 0, 0, 0, 1]));
    await client.close();
    client.dispose();
  });

  it.each(["open", "close"])(
    "discards a save after %s even with a reused PDFium handle",
    async (action) => {
      const { client, pdfium, delayImages, expectCancelled, retry } = await setup();
      await client.open(first, "first.pdf");
      const pending = await delayImages();
      if (action === "close") await client.close();
      else await client.open(second, "second.pdf");
      pending.resume();
      await expectCancelled(pending.result, "DOCUMENT_NOT_LOADED");
      expect(pdfium._FPDF_SaveAsCopy).not.toHaveBeenCalled();
      if (action === "close") await client.open(second, "second.pdf");
      expect(await client.listAnnotations()).toMatchObject([{ id: "stamp-2" }]);
      await retry([2, 0, 0, 0, 1]);
    },
  );

  it("rejects a save if annotations changed during full download, before image preparation", async () => {
    const { client, prepare, startSave, expectCancelled, retry } = await setup();
    const { ProgressivePdfSession } = await import("../src/worker/pdfium-progressive.js");
    const entered = deferred<void>();
    const full = deferred<Uint8Array>();
    const session = {
      destroy: vi.fn(),
      getStats: () => ({ active: true, totalBytes: first.length }),
      materializeFullBytes: vi.fn(() => {
        entered.resolve();
        return full.promise;
      }),
    };
    vi.spyOn(ProgressivePdfSession, "open").mockResolvedValueOnce({
      ok: true,
      docHandle: handle,
      session: session as unknown as ProgressivePdfSession,
    });
    await client.openProgressive({
      fileName: "first.pdf",
      url: "https://fixture.invalid/first.pdf",
    });
    const pending = startSave();
    await Promise.race([entered.promise, pending]);
    expect(session.materializeFullBytes).toHaveBeenCalledTimes(1);
    await expect(client.clearAnnotations()).resolves.toBe(true);
    full.resolve(first.slice());
    await expectCancelled(pending, "PAGE_OPERATION_FAILED");
    expect(prepare).not.toHaveBeenCalled();
    await retry([1, 0, 0, 0, 0]);
  });
});
