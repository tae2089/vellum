// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI mock symbols
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { Annotation, RedactionRegion } from "../src/annotation-types.js";
import { AnnotationCollabBridge } from "../src/collaboration.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";
import {
  detectPdfEncryptionState,
  parseIndirectObjects,
  splitObjectStream,
} from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  clearStoreHistoryJournal,
  recordJournalAdd,
  recordJournalRedo,
  recordJournalRemove,
  recordJournalReplaceAll,
  recordJournalUndo,
  recordJournalUpdate,
  scrubStoreAnnotationsForRedactions,
} from "../src/worker/annotation-history-scrub.js";
import { annotationIntersectsRedactions } from "../src/worker/annotation-redaction-geometry.js";
import {
  addStoreAnnotation,
  exportStoreJson,
  exportStoreXfdf,
  getStoreHistoryState,
  listStoreAnnotations,
  redoStore,
  removeStoreAnnotation,
  undoStore,
  updateStoreAnnotation,
} from "../src/worker/annotation-store-bridge.js";
import {
  captureLiveDocSnapshot,
  isPreMutationEditError,
  withEditRollback,
} from "../src/worker/edit-rollback.js";
import { scrubRedactedAnnotDisplayData } from "../src/worker/pdf-annot-redact-scrub.js";
import { executeWorkerSaveDocumentWithReport } from "../src/worker/pdf-worker-annot.js";
import { handlePdfWorkerOffloadOp } from "../src/worker/pdf-worker-ops.js";
import {
  executeWorkerDeletePage,
  executeWorkerMergeDocument,
} from "../src/worker/pdf-worker-page-ops.js";
import {
  extractPageFormFields,
  updatePageFormFieldWithRepair,
} from "../src/worker/pdfium-forms.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import {
  redactPageAnnotations,
  withRedactedAnnotNameCollector,
} from "../src/worker/pdfium-redaction-annot.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const localWasmDir = path.resolve(testDir, "../assets/wasm");
const sharedWasmDir = "/Volumes/ssd/codes/dootryon/packages/core/assets/wasm";
const wasmDir = fs.existsSync(path.join(localWasmDir, "pdfium.wasm"))
  ? localWasmDir
  : sharedWasmDir;
const hasPdfiumWasm =
  fs.existsSync(path.join(wasmDir, "pdfium.wasm")) &&
  fs.existsSync(path.join(wasmDir, "pdfium.js"));
const hasCoreWasm =
  fs.existsSync(path.join(wasmDir, "vellum_core.wasm")) &&
  fs.existsSync(path.join(wasmDir, "vellum_core.mjs"));

function buildMinimalPdf(objects: Array<{ num: number; body: string }>, rootNum = 1): Uint8Array {
  const header = encodeRawLatin1("%PDF-1.4\n");
  const chunks: Uint8Array[] = [header];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = header.byteLength;
  let maxObj = rootNum;
  for (const o of objects) {
    maxObj = Math.max(maxObj, o.num);
    offsets.set(o.num, cursor);
    generations.set(o.num, 0);
    const chunk = encodeRawLatin1(`${o.num} 0 obj\n${o.body}\nendobj\n`);
    chunks.push(chunk);
    cursor += chunk.byteLength;
  }
  const xref = formatClassicXref(offsets, generations);
  chunks.push(
    encodeRawLatin1(
      `${xref}trailer\n<< /Size ${maxObj + 1} /Root ${rootNum} 0 R >>\nstartxref\n${cursor}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

function buildTextPagesPdf(pageTexts: string[]): Uint8Array {
  const objects: Array<{ num: number; body: string }> = [];
  const kids: string[] = [];
  let nextNum = 4;
  for (const txt of pageTexts) {
    const contentNum = nextNum++;
    const pageNum = nextNum++;
    const stream = `BT /F1 18 Tf 50 700 Td (${txt}) Tj ET`;
    objects.push({
      num: contentNum,
      body: `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    });
    objects.push({
      num: pageNum,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNum} 0 R >>`,
    });
    kids.push(`${pageNum} 0 R`);
  }
  objects.unshift(
    { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { num: 2, body: `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageTexts.length} >>` },
    { num: 3, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
  );
  return buildMinimalPdf(objects, 1);
}

function makeFakeAnnotPdfium() {
  const mem = new ArrayBuffer(8192);
  const HEAPU8 = new Uint8Array(mem);
  const HEAP32 = new Int32Array(mem);
  const HEAPF32 = new Float32Array(mem);
  const HEAPF64 = new Float64Array(mem);
  let nextPtr = 64;
  const allocated = new Map<number, number>();
  const utf8 = (ptr: number) => {
    let end = ptr;
    while (HEAPU8[end] !== 0) end++;
    return new TextDecoder().decode(HEAPU8.subarray(ptr, end));
  };
  return {
    HEAPU8,
    HEAP32,
    HEAPF32,
    HEAPF64,
    utf8,
    _malloc(size: number) {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + size;
      allocated.set(p, size);
      return p;
    },
    _free() {},
    _FPDFPage_CloseAnnot: vi.fn(),
  };
}

let cachedPdfium: Promise<PdfiumModule> | null = null;
function loadRealPdfium(): Promise<PdfiumModule> {
  if (cachedPdfium) return cachedPdfium;
  cachedPdfium = (async () => {
    const req = createRequire(import.meta.url);
    const scriptText = fs.readFileSync(path.join(wasmDir, "pdfium.js"), "utf8");
    const pdfiumWasm = fs.readFileSync(path.join(wasmDir, "pdfium.wasm"));
    return new Promise<PdfiumModule>((resolve, reject) => {
      const config: Record<string, unknown> = {
        wasmBinary: pdfiumWasm,
        onRuntimeInitialized: () => {
          (config._FPDF_InitLibrary as () => void)();
          resolve(config as unknown as PdfiumModule);
        },
        onAbort: (r: unknown) => reject(new Error(`PDFium abort: ${String(r)}`)),
      };
      new Function("Module", "require", "__dirname", "__filename", scriptText)(
        config,
        req,
        wasmDir,
        path.join(wasmDir, "pdfium.js"),
      );
    });
  })();
  return cachedPdfium;
}

let cachedCore: Promise<VellumCoreModule> | null = null;
async function loadRealCore(): Promise<VellumCoreModule> {
  if (cachedCore) return cachedCore;
  cachedCore = (async () => {
    const mod = await import(/* @vite-ignore */ path.join(wasmDir, "vellum_core.mjs"));
    const wasmBinary = fs.readFileSync(path.join(wasmDir, "vellum_core.wasm"));
    return mod.default({ wasmBinary: new Uint8Array(wasmBinary) }) as Promise<VellumCoreModule>;
  })();
  return cachedCore;
}

function makeNote(
  id: string,
  pageIndex: number,
  x: number,
  y: number,
  contents: string,
  inReplyTo?: string,
): Annotation {
  return {
    id,
    pageIndex,
    rect: { x, y, width: 0.1, height: 0.05 },
    color: { r: 255, g: 200, b: 0, a: 255 },
    author: "tester",
    createdAt: "2026-01-01T00:00:00Z",
    ...(inReplyTo ? { inReplyTo } : {}),
    kind: { type: "note", contents },
  };
}

function extractPageTextViaPdfium(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
): string {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return "";
  const tp = pdfium._FPDFText_LoadPage(page);
  try {
    const count = pdfium._FPDFText_CountChars(tp);
    let out = "";
    for (let i = 0; i < count; i++) {
      const code = pdfium._FPDFText_GetUnicode(tp, i);
      if (code > 0) out += String.fromCharCode(code);
    }
    return out;
  } finally {
    pdfium._FPDFText_ClosePage(tp);
    pdfium._FPDF_ClosePage(page);
  }
}

describe("Phase 95-5: #1335 edit rollback & save-blocking", () => {
  it("rolls back to live pre-operation snapshot (not stale readDocBytes) on failed edit", () => {
    const staleBytes = encodeRawLatin1("%PDF-1.4 stale");
    const liveBytes = encodeRawLatin1("%PDF-1.4 live-with-redaction-and-form");
    let current = liveBytes;
    const runtime = {
      isCorrupted: () => false,
      assertNotCorrupted: vi.fn(),
      markCorrupted: vi.fn(),
      readDocBytes: () => staleBytes,
      requireDoc: () => ({
        docHandle: 1,
        pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
        pageCount: 1,
        pdfium: {
          _FPDF_SaveAsCopy: (doc: number, ptr: number) => {
            expect(doc).toBe(1);
            // Simulate callback writing liveBytes
            expect(ptr).toBeGreaterThanOrEqual(0);
            return 1;
          },
          HEAPU8: new Uint8Array(64),
          HEAP32: new Int32Array(16),
          _malloc: () => 8,
          _free: () => {},
          addFunction: (fn: (a: number, p: number, s: number) => number) => {
            (runtime as { _cb?: typeof fn })._cb = fn;
            return 1;
          },
          removeFunction: () => {},
        },
      }),
      reloadPdfBytesPreservingState: vi.fn((bytes: Uint8Array) => {
        current = bytes;
      }),
    };
    const origRequire = runtime.requireDoc;
    runtime.requireDoc = () => {
      const d = origRequire();
      const heap = new Uint8Array(256);
      heap.set(liveBytes, 32);
      d.pdfium.HEAPU8 = heap;
      d.pdfium.HEAP32 = new Int32Array(heap.buffer);
      d.pdfium._FPDF_SaveAsCopy = () => {
        const cb = (runtime as { _cb?: (a: number, p: number, s: number) => number })._cb;
        cb?.(0, 32, liveBytes.byteLength);
        return 1;
      };
      return d;
    };

    const snap = captureLiveDocSnapshot(runtime as unknown as PdfiumRuntime);
    expect(decodeRawLatin1(snap)).toBe("%PDF-1.4 live-with-redaction-and-form");

    expect(() =>
      withEditRollback(runtime as unknown as PdfiumRuntime, "delete page", () => {
        current = staleBytes;
        throw new VellumError("PAGE_OPERATION_FAILED", "prune failed");
      }),
    ).toThrow("prune failed");
    expect(runtime.reloadPdfBytesPreservingState).toHaveBeenCalledTimes(1);
    expect(decodeRawLatin1(current)).toBe("%PDF-1.4 live-with-redaction-and-form");
  });

  it("marks runtime corrupted and blocks save/export/offload when rollback itself fails", async () => {
    let corrupted = false;
    const runtime = {
      isCorrupted: () => corrupted,
      markCorrupted: () => {
        corrupted = true;
      },
      assertNotCorrupted: (op: string) => {
        if (corrupted) {
          throw new VellumError(
            "PAGE_OPERATION_FAILED",
            `Cannot ${op}: document state could not be restored after an error. Please reopen the document.`,
          );
        }
      },
      readDocBytes: () => encodeRawLatin1("%PDF-1.4 doc"),
      requireDoc: () => ({
        docHandle: 1,
        pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
        pageCount: 1,
        pdfium: {},
      }),
      reloadPdfBytesPreservingState: () => {
        throw new Error("OOM during reload");
      },
    } as unknown as PdfiumRuntime;

    expect(() =>
      withEditRollback(runtime, "Redaction", () => {
        throw new Error("inner fail");
      }),
    ).toThrow(/could not be restored.*Saving is blocked/i);
    expect(corrupted).toBe(true);

    await expect(
      executeWorkerSaveDocumentWithReport(runtime, undefined, new Set(), () => {}),
    ).rejects.toThrow(/Cannot save document: document state could not be restored/);
    expect(() =>
      handlePdfWorkerOffloadOp(runtime, { id: 1, type: "optimizeDocument" }, () => {}, new Set()),
    ).toThrow(/Cannot optimize document/);
    expect(() =>
      handlePdfWorkerOffloadOp(runtime, { id: 2, type: "convertToPdfA2b" }, () => {}, new Set()),
    ).toThrow(/Cannot convert document to PDF\/A-2b/);
    expect(() =>
      handlePdfWorkerOffloadOp(runtime, { id: 3, type: "validateCompliance" }, () => {}, new Set()),
    ).toThrow(/Cannot validate compliance/);
  });

  it("skips rollback on pre-mutation errors and notifies VellumEngine state on unrecoverable rollback", async () => {
    expect(
      isPreMutationEditError(new VellumError("INVALID_PASSWORD", "pwd"), "mergeDocument"),
    ).toBe(true);
    expect(isPreMutationEditError(new VellumError("INVALID_PAGE_INDEX", "bad"), "deletePage")).toBe(
      true,
    );
    expect(
      isPreMutationEditError(
        new VellumError("PAGE_OPERATION_FAILED", "Cannot delete the last remaining page."),
        "deletePage",
      ),
    ).toBe(true);

    const reload = vi.fn();
    const runtime = {
      isCorrupted: () => false,
      assertNotCorrupted: () => {},
      readDocBytes: () => encodeRawLatin1("%PDF-1.4 doc"),
      requireDoc: () => ({ docHandle: 1, pages: [], pageCount: 1, pdfium: {} }),
      reloadPdfBytesPreservingState: reload,
    } as unknown as PdfiumRuntime;
    expect(() =>
      withEditRollback(
        runtime,
        "merge document",
        () => {
          throw new VellumError("INVALID_PASSWORD", "Source PDF encrypted");
        },
        { isPreMutation: (e) => isPreMutationEditError(e, "mergeDocument") },
      ),
    ).toThrow("Source PDF encrypted");
    expect(reload).not.toHaveBeenCalled();

    const engine = new VellumEngine();
    (engine as unknown as { activeAdapter: unknown }).activeAdapter = {
      id: "mock",
      canHandle: () => true,
      load: async () => ({
        title: "t",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [],
        outline: [],
      }),
      renderPage: async () => {},
      dispose: () => {},
      applyRedactions: async () => {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          "Redaction failed and the previous document state could not be restored. Saving is blocked until you reopen the document.",
        );
      },
    };
    await expect(
      engine.applyRedactions([{ pageIndex: 0, rect: { x: 0, y: 0, width: 0.2, height: 0.2 } }]),
    ).rejects.toThrow(/could not be restored/);
    expect(engine.getState().errorCode).toBe("PAGE_OPERATION_FAILED");
    expect(engine.getState().error).toMatch(/could not be restored/);
  });

  it.skipIf(!hasPdfiumWasm || !hasCoreWasm)(
    "real PDFium: preserves redaction, form value, and page delete across failed merge/delete/redact & reopen",
    async () => {
      const pdfium = await loadRealPdfium();
      const core = await loadRealCore();
      const storeHandle = core._vellum_rs_store_create();
      const basePdf = buildTextPagesPdf(["SECRET ONE", "KEEP TWO", "DELETE THREE"]);
      const withForm = appendAcroFormFieldsToPdf(
        basePdf,
        [
          {
            pageIndex: 1,
            name: "owner",
            type: "text",
            rect: { x: 0.1, y: 0.3, width: 0.4, height: 0.06 },
            defaultValue: "INITIAL",
          },
        ],
        [
          { pageIndex: 0, width: 612, height: 792, rotation: 0 },
          { pageIndex: 1, width: 612, height: 792, rotation: 0 },
          { pageIndex: 2, width: 612, height: 792, rotation: 0 },
        ],
      );
      let handle = loadPdfBytesHandle(pdfium, withForm);
      let docBytes = new Uint8Array(withForm);
      let formHandle = 0;
      const runtime = {
        corrupted: false,
        assertNotCorrupted(op: string) {
          if (this.corrupted) throw new VellumError("PAGE_OPERATION_FAILED", `Blocked ${op}`);
        },
        isCorrupted() {
          return this.corrupted;
        },
        markCorrupted() {
          this.corrupted = true;
        },
        markDirty() {},
        invalidateSearchIndex() {},
        getPassword: () => undefined,
        readDocBytes: () => docBytes,
        requireStore: () => ({ core, storeHandle }),
        refreshDocumentInfo: () => ({
          title: "t",
          mimeType: "application/pdf",
          pageCount: pdfium._FPDF_GetPageCount(handle.docHandle),
          pages: Array.from({ length: pdfium._FPDF_GetPageCount(handle.docHandle) }, (_, i) => ({
            pageIndex: i,
            width: 612,
            height: 792,
            rotation: 0 as const,
          })),
          outline: [],
        }),
        requireDoc: () => ({
          pdfium,
          docHandle: handle.docHandle,
          pageCount: pdfium._FPDF_GetPageCount(handle.docHandle),
          pages: Array.from({ length: pdfium._FPDF_GetPageCount(handle.docHandle) }, (_, i) => ({
            pageIndex: i,
            width: 612,
            height: 792,
            rotation: 0 as const,
          })),
        }),
        reloadPdfBytesPreservingState(next: Uint8Array) {
          const nextHandle = loadPdfBytesHandle(pdfium, next, undefined, true);
          if (formHandle) {
            pdfium._FPDFDOC_ExitFormFillEnvironment(formHandle);
            formHandle = 0;
          }
          pdfium._FPDF_CloseDocument(handle.docHandle);
          pdfium._free(handle.dataPtr);
          handle = nextHandle;
          docBytes = new Uint8Array(next);
          return this.refreshDocumentInfo();
        },
      } as unknown as PdfiumRuntime;

      try {
        // 1) Update form value in memory (NOT reloading docBytes yet!)
        const updated = updatePageFormFieldWithRepair(
          pdfium,
          handle.docHandle,
          1,
          0,
          "FORM_KEEP_ME",
          docBytes,
          undefined,
          true,
          (b) => runtime.reloadPdfBytesPreservingState(b),
        );
        expect(updated).toBe(true);
        // 2) Redact "SECRET ONE" on page 0
        applyPdfRedactions(pdfium, handle.docHandle, runtime.requireDoc().pages, [
          { pageIndex: 0, rect: { x: 0.05, y: 0.05, width: 0.6, height: 0.12 } },
        ]);
        // 3) Delete page 2 ("DELETE THREE")
        executeWorkerDeletePage(runtime, 2);
        // 4) Attempt failing merge with corrupt bytes
        expect(() =>
          withEditRollback(
            runtime,
            "merge document",
            () =>
              executeWorkerMergeDocument(
                runtime,
                encodeRawLatin1("not-a-pdf").buffer as ArrayBuffer,
              ),
            { isPreMutation: (e) => isPreMutationEditError(e, "mergeDocument") },
          ),
        ).toThrow();
        // 5) Attempt failing deletePage (simulating failure after mutation)
        expect(() =>
          withEditRollback(runtime, "delete page", () => {
            pdfium._FPDFPage_Delete(handle.docHandle, 1);
            throw new VellumError("PAGE_OPERATION_FAILED", "simulated prune crash");
          }),
        ).toThrow("simulated prune crash");
        // 6) Attempt failing redaction via executeWorkerRedactionsAtomic
        expect(() =>
          executeWorkerRedactionsAtomic(
            {
              runtime,
              redactedFieldNames: new Set(),
              redactedAnnotNames: new Set(),
              onAnnotationsChanged: () => {},
            },
            [{ pageIndex: 99, rect: { x: 0, y: 0, width: 0.1, height: 0.1 } }],
          ),
        ).toThrow();

        // Save and re-open to verify ALL prior edits survived!
        const finalBytes = new Uint8Array(savePdfDocument(pdfium, handle.docHandle));
        const reopened = loadPdfBytesHandle(pdfium, finalBytes);
        try {
          expect(pdfium._FPDF_GetPageCount(reopened.docHandle)).toBe(2);
          expect(extractPageTextViaPdfium(pdfium, reopened.docHandle, 0)).not.toContain("SECRET");
          expect(extractPageTextViaPdfium(pdfium, reopened.docHandle, 1)).toContain("KEEP TWO");
          const fields = extractPageFormFields(pdfium, reopened.docHandle, 1, 612, 792, finalBytes);
          expect(fields[0]?.value).toBe("FORM_KEEP_ME");
        } finally {
          pdfium._FPDF_CloseDocument(reopened.docHandle);
          pdfium._free(reopened.dataPtr);
        }
      } finally {
        clearStoreHistoryJournal(storeHandle);
        core._vellum_rs_store_destroy(storeHandle);
        pdfium._FPDF_CloseDocument(handle.docHandle);
        pdfium._free(handle.dataPtr);
      }
    },
  );
});

describe("Phase 95-5: #1558 annotation & form-field display data redaction", () => {
  it("clears /AP modes, display keys, cascades to /Popup and /IRT replies, and fails closed", () => {
    const fake = makeFakeAnnotPdfium();
    const apCalls: Array<{ annot: number; mode: number; ptr: number }> = [];
    const clearedKeys = new Map<number, string[]>();
    const removed: number[] = [];
    // 0: masked note (NM=n1, Popup->1), 1: popup outside mask, 2: reply (IRT->0) outside mask, 3: unmasked note
    const rects = [
      [10, 10, 50, 50],
      [300, 300, 400, 400],
      [320, 320, 420, 420],
      [500, 500, 550, 550],
    ];
    const subtypes = [1, 16, 1, 1];
    const nms = ["n1", "p1", "r1", "keep"];
    const mod = {
      ...fake,
      _FPDFPage_GetAnnotCount: () => 4,
      _FPDFPage_GetAnnot: (_p: number, i: number) => 100 + i,
      _FPDFAnnot_GetRect: (a: number, ptr: number) => {
        fake.HEAPF32.set(rects[a - 100], ptr >> 2);
        return 1;
      },
      _FPDFAnnot_GetSubtype: (a: number) => subtypes[a - 100],
      _FPDFAnnot_HasKey: (a: number, kPtr: number) => {
        const k = fake.utf8(kPtr);
        if (a === 100 && k === "Popup") return 1;
        if (a === 101 && k === "Parent") return 1;
        if (a === 102 && k === "IRT") return 1;
        return 0;
      },
      _FPDFAnnot_GetLinkedAnnot: (a: number, kPtr: number) => {
        const k = fake.utf8(kPtr);
        if (a === 100 && k === "Popup") return 101;
        if (a === 101 && k === "Parent") return 100;
        if (a === 102 && k === "IRT") return 100;
        return 0;
      },
      _FPDFPage_GetAnnotIndex: (_p: number, a: number) => a - 100,
      _FPDFAnnot_GetStringValue: (a: number, kPtr: number, bufPtr: number) => {
        if (fake.utf8(kPtr) !== "NM") return 0;
        const text = nms[a - 100];
        if (bufPtr) {
          for (let i = 0; i < text.length; i++) {
            fake.HEAPU8[bufPtr + i * 2] = text.charCodeAt(i);
            fake.HEAPU8[bufPtr + i * 2 + 1] = 0;
          }
          fake.HEAPU8[bufPtr + text.length * 2] = 0;
          fake.HEAPU8[bufPtr + text.length * 2 + 1] = 0;
        }
        return (text.length + 1) * 2;
      },
      _FPDFAnnot_SetAP: (a: number, mode: number, ptr: number) => {
        apCalls.push({ annot: a, mode, ptr });
        return 1;
      },
      _FPDFAnnot_SetStringValue: (a: number, kPtr: number) => {
        const list = clearedKeys.get(a) ?? [];
        list.push(fake.utf8(kPtr));
        clearedKeys.set(a, list);
        return 1;
      },
      _FPDFPage_RemoveAnnot: (_p: number, idx: number) => {
        removed.push(idx);
        return 1;
      },
    } as unknown as PdfiumModule;

    const captured = new Set<string>();
    const { result: count, removedAnnotCount } = withRedactedAnnotNameCollector(captured, () =>
      redactPageAnnotations(mod, 1, 1, [{ left: 0, bottom: 0, right: 60, top: 60 }], 16, new Set()),
    );
    expect(count).toBe(3);
    expect(removedAnnotCount).toBe(3);
    expect(removed).toEqual([2, 1, 0]);
    expect([...captured].sort()).toEqual(["n1", "p1", "r1"]);
    expect(apCalls.filter((c) => c.annot === 100 && c.ptr === 0).map((c) => c.mode)).toEqual([
      0, 1, 2,
    ]);
    expect(clearedKeys.get(100)).toEqual(
      expect.arrayContaining([
        "Contents",
        "Subj",
        "RC",
        "DA",
        "DS",
        "TU",
        "TM",
        "V",
        "DV",
        "RV",
        "NM",
      ]),
    );
    expect(clearedKeys.has(103)).toBe(false);

    // Fail-closed checks
    expect(() =>
      redactPageAnnotations(
        {} as unknown as PdfiumModule,
        1,
        1,
        [{ left: 0, bottom: 0, right: 10, top: 10 }],
        16,
      ),
    ).toThrow(/annotation APIs are unavailable/);
    expect(() =>
      redactPageAnnotations(
        { ...mod, _FPDFAnnot_GetRect: () => 0 } as unknown as PdfiumModule,
        1,
        1,
        [{ left: 0, bottom: 0, right: 10, top: 10 }],
        16,
      ),
    ).toThrow(/Failed to read bounds/);
  });

  it("scrubs /AP streams, /Popup, /IRT, /MK, /RC, parent/sibling fields while keeping unmasked intact", () => {
    const pdf = buildMinimalPdf([
      { num: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm 10 0 R >>" },
      { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      {
        num: 3,
        body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R] >>",
      },
      // Masked note + popup + reply
      {
        num: 4,
        body: "<< /Type /Annot /Subtype /Text /NM (mask-note) /Contents (SECRET_NOTE) /Subj (SECRET_SUBJ) /RC (<b>SECRET_RC</b>) /Popup 5 0 R /AP << /N 12 0 R /R 13 0 R /D 14 0 R >> >>",
      },
      {
        num: 5,
        body: "<< /Type /Annot /Subtype /Popup /NM (mask-popup) /Parent 4 0 R /Contents (SECRET_POPUP) >>",
      },
      {
        num: 6,
        body: "<< /Type /Annot /Subtype /Text /NM (mask-reply) /IRT 4 0 R /Contents (SECRET_REPLY) >>",
      },
      // Unmasked note
      {
        num: 7,
        body: "<< /Type /Annot /Subtype /Text /NM (safe-note) /Contents (SAFE_NOTE) /AP << /N 15 0 R >> >>",
      },
      // Masked widget linked to parent field 11
      {
        num: 8,
        body: "<< /Type /Annot /Subtype /Widget /Parent 11 0 R /MK << /CA (SECRET_MK) >> /AP << /N 16 0 R >> >>",
      },
      // Unmasked widget
      {
        num: 9,
        body: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (public_field) /V (SAFE_FIELD_VAL) /AP << /N 17 0 R >> >>",
      },
      { num: 10, body: "<< /Fields [11 0 R 9 0 R] >>" },
      {
        num: 11,
        body: "<< /FT /Tx /T (secret_field) /V (SECRET_V) /DV (SECRET_DV) /RV (SECRET_RV) /TU (SECRET_TU) /TM (SECRET_TM) /Kids [8 0 R] >>",
      },
      { num: 12, body: "<< /Length 13 >>\nstream\nSECRET_AP_N__\nendstream" },
      { num: 13, body: "<< /Length 13 >>\nstream\nSECRET_AP_R__\nendstream" },
      { num: 14, body: "<< /Length 13 >>\nstream\nSECRET_AP_D__\nendstream" },
      { num: 15, body: "<< /Length 11 >>\nstream\nSAFE_AP_N__\nendstream" },
      { num: 16, body: "<< /Length 13 >>\nstream\nSECRET_WID_AP\nendstream" },
      { num: 17, body: "<< /Length 11 >>\nstream\nSAFE_WID_AP\nendstream" },
    ]);

    expect(detectPdfEncryptionState(pdf)).toBe("unencrypted");
    const res = scrubRedactedAnnotDisplayData(pdf, {
      redactedAnnotNames: new Set(["mask-note"]),
      redactedFieldNames: new Set(["secret_field"]),
    });
    const outText = decodeRawLatin1(res.bytes);
    for (const secret of [
      "SECRET_NOTE",
      "SECRET_SUBJ",
      "SECRET_RC",
      "SECRET_POPUP",
      "SECRET_REPLY",
      "SECRET_AP_N__",
      "SECRET_AP_R__",
      "SECRET_AP_D__",
      "SECRET_V",
      "SECRET_DV",
      "SECRET_RV",
      "SECRET_TU",
      "SECRET_TM",
      "SECRET_MK",
      "SECRET_WID_AP",
      "mask-note",
      "mask-popup",
      "mask-reply",
    ]) {
      expect(outText).not.toContain(secret);
    }
    for (const safe of ["SAFE_NOTE", "SAFE_AP_N__", "SAFE_FIELD_VAL", "SAFE_WID_AP", "safe-note"]) {
      expect(outText).toContain(safe);
    }

    // Fail-closed checks
    expect(() =>
      scrubRedactedAnnotDisplayData(encodeRawLatin1("garbage"), {
        redactedAnnotNames: new Set(["x"]),
        redactedFieldNames: new Set(),
      }),
    ).toThrow(/encryption status could not be determined/);
    const objStmPdf = buildMinimalPdf([
      { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { num: 2, body: "<< /Type /Pages /Kids [] /Count 0 /Type /ObjStm /N 0 /First 0 >>" },
    ]);
    expect(() =>
      scrubRedactedAnnotDisplayData(objStmPdf, {
        redactedAnnotNames: new Set(["x"]),
        redactedFieldNames: new Set(),
      }),
    ).toThrow(/compressed \/ObjStm/);
  });

  it.skipIf(!hasPdfiumWasm)(
    "real PDFium: redacts annotation /AP + /Popup + /IRT + form widget & reopens cleanly",
    async () => {
      const pdfium = await loadRealPdfium();
      const raw = buildMinimalPdf([
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm 10 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          num: 3,
          body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R] >>",
        },
        {
          num: 4,
          body: "<< /Type /Annot /Subtype /Text /Rect [40 700 90 750] /NM (pdf-mask-note) /Contents (PDF_SECRET_NOTE) /Subj (PDF_SECRET_SUBJ) /RC (PDF_SECRET_RC) /Popup 5 0 R /AP << /N 12 0 R /R 13 0 R /D 14 0 R >> >>",
        },
        {
          num: 5,
          body: "<< /Type /Annot /Subtype /Popup /Rect [200 200 320 260] /NM (pdf-mask-popup) /Parent 4 0 R /Contents (PDF_SECRET_POPUP) >>",
        },
        {
          num: 6,
          body: "<< /Type /Annot /Subtype /Text /Rect [210 210 280 250] /NM (pdf-mask-reply) /IRT 4 0 R /Contents (PDF_SECRET_REPLY) >>",
        },
        {
          num: 7,
          body: "<< /Type /Annot /Subtype /Text /Rect [40 80 120 140] /NM (pdf-safe-note) /Contents (PDF_SAFE_NOTE) /AP << /N 15 0 R >> >>",
        },
        {
          num: 8,
          body: "<< /Type /Annot /Subtype /Widget /Rect [40 600 200 630] /FT /Tx /T (secret_tx) /V (PDF_SECRET_VAL) /DV (PDF_SECRET_DV) /AP << /N 16 0 R >> >>",
        },
        {
          num: 9,
          body: "<< /Type /Annot /Subtype /Widget /Rect [40 200 200 230] /FT /Tx /T (safe_tx) /V (PDF_SAFE_VAL) /AP << /N 17 0 R >> >>",
        },
        { num: 10, body: "<< /Fields [8 0 R 9 0 R] >>" },
        {
          num: 12,
          body: "<< /Type /XObject /Subtype /Form /BBox [0 0 50 50] /Length 14 >>\nstream\nPDF_AP_SECRETN\nendstream",
        },
        {
          num: 13,
          body: "<< /Type /XObject /Subtype /Form /BBox [0 0 50 50] /Length 14 >>\nstream\nPDF_AP_SECRETR\nendstream",
        },
        {
          num: 14,
          body: "<< /Type /XObject /Subtype /Form /BBox [0 0 50 50] /Length 14 >>\nstream\nPDF_AP_SECRETD\nendstream",
        },
        {
          num: 15,
          body: "<< /Type /XObject /Subtype /Form /BBox [0 0 50 50] /Length 11 >>\nstream\nPDF_AP_SAFE\nendstream",
        },
        {
          num: 16,
          body: "<< /Type /XObject /Subtype /Form /BBox [0 0 100 30] /Length 14 >>\nstream\nPDF_WID_SECRET\nendstream",
        },
        {
          num: 17,
          body: "<< /Type /XObject /Subtype /Form /BBox [0 0 100 30] /Length 12 >>\nstream\nPDF_WID_SAFE\nendstream",
        },
      ]);
      const h = loadPdfBytesHandle(pdfium, raw);
      try {
        const redactedFieldNames = new Set<string>();
        const redactedAnnotNames = new Set<string>();
        const { result, removedAnnotCount } = withRedactedAnnotNameCollector(
          redactedAnnotNames,
          () =>
            applyPdfRedactions(
              pdfium,
              h.docHandle,
              [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
              [
                { pageIndex: 0, rect: { x: 0.05, y: 0.04, width: 0.35, height: 0.1 } },
                { pageIndex: 0, rect: { x: 0.05, y: 0.19, width: 0.35, height: 0.06 } },
              ],
              redactedFieldNames,
              raw,
            ),
        );
        expect(removedAnnotCount).toBeGreaterThanOrEqual(4);
        expect(result.pagesModified).toBe(1);
        const saved = new Uint8Array(savePdfDocument(pdfium, h.docHandle));
        const scrubbed = scrubRedactedAnnotDisplayData(saved, {
          redactedFieldNames,
          redactedAnnotNames,
          pruneUnreachable: true,
        });
        const text = decodeRawLatin1(scrubbed.bytes);
        for (const s of [
          "PDF_SECRET_NOTE",
          "PDF_SECRET_SUBJ",
          "PDF_SECRET_RC",
          "PDF_SECRET_POPUP",
          "PDF_SECRET_REPLY",
          "PDF_SECRET_VAL",
          "PDF_SECRET_DV",
          "PDF_AP_SECRETN",
          "PDF_AP_SECRETR",
          "PDF_AP_SECRETD",
          "PDF_WID_SECRET",
        ]) {
          expect(text).not.toContain(s);
        }
        expect(text).toContain("PDF_SAFE_NOTE");
        expect(text).toContain("PDF_SAFE_VAL");
        expect(text).not.toContain("/Fields[8 0 R");
        // Confirm safe /AP Form XObject streams (compressed by PDFium with FlateDecode) survived intact.
        const inflatedStreams = parseIndirectObjects(scrubbed.bytes)
          .map((o) => {
            const sp = splitObjectStream(o.bodyBytes);
            if (!sp) return "";
            const dict = decodeRawLatin1(o.bodyBytes.subarray(0, sp.dictEnd));
            const rawData = o.bodyBytes.subarray(sp.dataStart, sp.dataEnd);
            const data = /\/FlateDecode/.test(dict) ? zlibInflateSync(rawData) : rawData;
            return data ? decodeRawLatin1(data) : "";
          })
          .join("\n");
        expect(inflatedStreams).toContain("PDF_AP_SAFE");
        expect(inflatedStreams).toContain("PDF_WID_SAFE");
        for (const s of ["PDF_AP_SECRETN", "PDF_AP_SECRETR", "PDF_AP_SECRETD", "PDF_WID_SECRET"]) {
          expect(inflatedStreams).not.toContain(s);
        }

        // Reopen in PDFium and verify unmasked annotation remains readable
        const reopened = loadPdfBytesHandle(pdfium, scrubbed.bytes);
        try {
          const p = pdfium._FPDF_LoadPage(reopened.docHandle, 0);
          expect(pdfium._FPDFPage_GetAnnotCount(p)).toBe(1);
          pdfium._FPDF_ClosePage(p);
        } finally {
          pdfium._FPDF_CloseDocument(reopened.docHandle);
          pdfium._free(reopened.dataPtr);
        }
      } finally {
        pdfium._FPDF_CloseDocument(h.docHandle);
        pdfium._free(h.dataPtr);
      }
    },
  );
});

describe("Phase 95-5: #1589 viewer-added/imported annotations & edit history redaction", () => {
  it("detects overlap across all annotation shapes while excluding redact marks", () => {
    const region: RedactionRegion[] = [
      { pageIndex: 0, rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } },
    ];
    const inkCrossing: Annotation = {
      id: "ink-1",
      pageIndex: 0,
      rect: { x: 0, y: 0, width: 0.05, height: 0.05 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: {
        type: "ink",
        strokeWidth: 2,
        strokes: [
          [
            { x: 0.1, y: 0.5 },
            { x: 0.9, y: 0.5 },
          ],
        ],
      },
    };
    const arrowCrossing: Annotation = {
      id: "arr-1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.05, height: 0.05 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "arrow", start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, strokeWidth: 2 },
    };
    const redactMark: Annotation = {
      id: "red-1",
      pageIndex: 0,
      rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "redact", overlayText: "REDACTED", applied: true },
    };
    expect(annotationIntersectsRedactions(inkCrossing, region)).toBe(true);
    expect(annotationIntersectsRedactions(arrowCrossing, region)).toBe(true);
    expect(annotationIntersectsRedactions(redactMark, region)).toBe(false);
    expect(annotationIntersectsRedactions(makeNote("safe", 0, 0.05, 0.05, "OK"), region)).toBe(
      false,
    );
  });

  it.skipIf(!hasCoreWasm)(
    "real Rust store: purges viewer/XFDF annotations + replies + undo/redo history while keeping unmasked intact",
    async () => {
      const core = await loadRealCore();
      const store = core._vellum_rs_store_create();
      expect(store).toBeGreaterThan(0);

      const safe1 = makeNote("safe-1", 0, 0.05, 0.05, "SAFE_ORIGINAL");
      const safe1Updated = makeNote("safe-1", 0, 0.05, 0.05, "SAFE_UPDATED");
      const secretNote = makeNote("secret-1", 0, 0.42, 0.42, "TOP_SECRET_VIEWER_NOTE");
      const secretReply = makeNote("reply-1", 0, 0.8, 0.8, "SECRET_REPLY_OUTSIDE_BOX", "secret-1");
      const xfdfSecret = makeNote("xfdf-1", 0, 0.45, 0.45, "TOP_SECRET_XFDF");
      const deletedSecret = makeNote("del-secret", 0, 0.46, 0.46, "DELETED_SECRET_IN_UNDO");
      const undoneSecret = makeNote("redo-secret", 0, 0.47, 0.47, "UNDONE_SECRET_IN_REDO");

      const addTracked = (a: Annotation) => {
        const before = listStoreAnnotations(core, store);
        addStoreAnnotation(core, store, a);
        recordJournalAdd(core, store, before, a);
      };
      addTracked(safe1);
      addTracked(secretNote);
      addTracked(secretReply);
      {
        const before = listStoreAnnotations(core, store);
        addStoreAnnotation(core, store, xfdfSecret);
        recordJournalReplaceAll(core, store, before, listStoreAnnotations(core, store));
      }
      {
        const before = listStoreAnnotations(core, store);
        updateStoreAnnotation(core, store, safe1Updated);
        recordJournalUpdate(core, store, before, safe1, safe1Updated);
      }
      addTracked(deletedSecret);
      {
        const before = listStoreAnnotations(core, store);
        removeStoreAnnotation(core, store, deletedSecret.id);
        recordJournalRemove(core, store, before, listStoreAnnotations(core, store));
      }
      addTracked(undoneSecret);
      undoStore(core, store);
      recordJournalUndo(store);

      const scrub = scrubStoreAnnotationsForRedactions(core, store, [
        { pageIndex: 0, rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } },
      ]);
      expect(scrub.newStoreHandle).not.toBeNull();
      const cleanStore = scrub.newStoreHandle as number;

      try {
        // Verify save/export/collab all see identical cleaned output
        const list = listStoreAnnotations(core, cleanStore);
        const xfdf = exportStoreXfdf(core, cleanStore, [
          { pageIndex: 0, width: 612, height: 792, rotation: 0 },
        ]);
        const json = exportStoreJson(core, cleanStore);
        const sentEvents: string[] = [];
        const bridge = new AnnotationCollabBridge(
          {
            exportXfdf: async () => xfdf,
            importXfdf: async () => 0,
          },
          { send: (e) => sentEvents.push(e.xfdf), onReceive: () => () => {} },
        );
        await bridge.broadcast("update", "safe-1");
        bridge.dispose();

        expect(list.map((a) => a.id)).toEqual(["safe-1"]);
        for (const payload of [xfdf, json, sentEvents[0] ?? ""]) {
          expect(payload).toContain("SAFE_UPDATED");
          expect(payload).not.toContain("TOP_SECRET_VIEWER_NOTE");
          expect(payload).not.toContain("SECRET_REPLY_OUTSIDE_BOX");
          expect(payload).not.toContain("TOP_SECRET_XFDF");
          expect(payload).not.toContain("DELETED_SECRET_IN_UNDO");
          expect(payload).not.toContain("UNDONE_SECRET_IN_REDO");
        }

        // Verify undo/redo keeps cleaned state while unmasked history stays intact!
        expect(redoStore(core, cleanStore)).toBe(false);
        expect(getStoreHistoryState(core, cleanStore).canUndo).toBe(true);
        expect(undoStore(core, cleanStore)).toBe(true);
        recordJournalUndo(cleanStore);
        expect(listStoreAnnotations(core, cleanStore)).toEqual([safe1]);
        expect(redoStore(core, cleanStore)).toBe(true);
        recordJournalRedo(cleanStore);
        expect(listStoreAnnotations(core, cleanStore)).toEqual([safe1Updated]);
      } finally {
        clearStoreHistoryJournal(store);
        core._vellum_rs_store_destroy(store);
        clearStoreHistoryJournal(cleanStore);
        core._vellum_rs_store_destroy(cleanStore);
      }
    },
  );
});
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI mock symbols
