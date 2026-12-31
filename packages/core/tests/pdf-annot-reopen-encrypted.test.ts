import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { VellumError } from "../src/errors.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { inspectPdfEncryption } from "../src/pdf-encryption-inspect.js";
import { hasTrailerEncryptBytes } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import type { PdfEncryptionAlgorithm } from "../src/types.js";
import { listStoreAnnotations } from "../src/worker/annotation-store-bridge.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import { parseFreeTextAppearance, parsePdfDateToIso } from "../src/worker/pdfium-annot-import.js";
import { linkReplyAnnotationsDetailed } from "../src/worker/pdfium-annot-metadata.js";
import { finalizeSavedAnnotations } from "../src/worker/pdfium-annot-save-finalize.js";
import {
  clearImportedPdfAnnotations,
  getImportedPdfAnnotations,
  importPdfAnnotationsIntoStore,
  markImportedAnnotPagesChanged,
  syncLivePdfAnnotationsRemoved,
} from "../src/worker/pdfium-annot-sync.js";
import { preparePdfDocument } from "../src/worker/pdfium-document.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";

const WASM_DIR = resolve(import.meta.dirname, "../assets/wasm");
const HAS_DUAL_WASM =
  existsSync(resolve(WASM_DIR, "pdfium.mjs")) &&
  existsSync(resolve(WASM_DIR, "pdfium.wasm")) &&
  existsSync(resolve(WASM_DIR, "vellum_core.mjs")) &&
  existsSync(resolve(WASM_DIR, "vellum_core.wasm"));

function buildMinimalPdf(extraObjects: string[] = [], pageAnnotsRef = ""): Uint8Array {
  const annotsPart = pageAnnotsRef ? ` /Annots ${pageAnnotsRef}` : "";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R${annotsPart} >>`,
    "<< /Length 2 >>\nstream\n()\nendstream",
    ...extraObjects,
  ];
  const header = "%PDF-1.4\n";
  const parts: string[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;
  objs.forEach((body, idx) => {
    const n = idx + 1;
    offsets[n] = cursor;
    const chunk = `${n} 0 obj\n${body}\nendobj\n`;
    parts.push(chunk);
    cursor += chunk.length;
  });
  const xrefOff = cursor;
  parts.push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objs.length; i++) {
    parts.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  parts.push(
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /ID [<0102030405060708090A0B0C0D0E0F10> <0102030405060708090A0B0C0D0E0F10>] >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  return encodeRawLatin1(parts.join(""));
}

let cachedDualWasm: Promise<{ pdfium: PdfiumModule; core: VellumCoreModule }> | null = null;

function loadDualWasm(): Promise<{ pdfium: PdfiumModule; core: VellumCoreModule }> {
  if (cachedDualWasm) return cachedDualWasm;
  cachedDualWasm = (async () => {
    const req = createRequire(import.meta.url);
    const pdfiumJsPath = resolve(WASM_DIR, "pdfium.js");
    const pdfiumCode = readFileSync(pdfiumJsPath, "utf8");
    const pdfium = await new Promise<PdfiumModule>((resolveMod, rejectMod) => {
      const moduleConfig: Record<string, unknown> = {
        wasmBinary: readFileSync(resolve(WASM_DIR, "pdfium.wasm")),
        onRuntimeInitialized() {
          resolveMod(moduleConfig as unknown as PdfiumModule);
        },
        onAbort: rejectMod,
      };
      const runner = vm.runInThisContext(
        `(function(Module, module, exports, require, __dirname, __filename) {\n${pdfiumCode}\n})`,
        { filename: pdfiumJsPath },
      ) as (...args: unknown[]) => void;
      runner(moduleConfig, undefined, undefined, req, WASM_DIR, pdfiumJsPath);
    });
    pdfium._FPDF_InitLibrary();

    const coreMod = await import(pathToFileURL(resolve(WASM_DIR, "vellum_core.mjs")).href);
    const { default: coreFactory } = coreMod as {
      default: (cfg: Record<string, unknown>) => Promise<VellumCoreModule>;
    };
    const core = await coreFactory({
      wasmBinary: readFileSync(resolve(WASM_DIR, "vellum_core.wasm")),
    });
    return { pdfium, core };
  })();
  return cachedDualWasm;
}

function makeNote(overrides: Partial<Annotation> & { id: string; contents?: string }): Annotation {
  const { id, contents = "Memo", ...rest } = overrides;
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.2, width: 0.05, height: 0.05 },
    color: { r: 255, g: 214, b: 0, a: 255 },
    author: "Kim",
    createdAt: "2026-12-27T02:00:00Z",
    kind: { type: "note", contents },
    ...rest,
  };
}

function makeRect(
  id: string,
  x: number,
  y: number,
  color: Annotation["color"] = { r: 37, g: 99, b: 235, a: 255 },
  fill: Annotation["color"] | null = null,
): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x, y, width: 0.25, height: 0.12 },
    color,
    author: "Reviewer",
    createdAt: "2026-12-27T02:00:00Z",
    kind: { type: "rectangle", strokeWidth: 2.5, fill },
  };
}

describe("PDF annotation reopen & encrypted reply link preservation (#1625, #1561)", () => {
  it("parses PDF dates and FreeText /DA appearance strings accurately", () => {
    expect(parsePdfDateToIso("D:20261227021530Z")).toBe("2026-12-27T02:15:30Z");
    expect(parsePdfDateToIso("D:20261227111530+09'00'")).toBe("2026-12-27T11:15:30+09:00");
    expect(parsePdfDateToIso("")).toBeNull();
    expect(parseFreeTextAppearance("/Helv 16 Tf 0.200 0.400 0.800 rg")).toEqual({
      fontSize: 16,
      color: { r: 51, g: 102, b: 204, a: 255 },
    });
    expect(parseFreeTextAppearance("/Helv 12 Tf 0.5 g")).toEqual({
      fontSize: 12,
      color: { r: 128, g: 128, b: 128, a: 255 },
    });
  });

  it("#1561: reports unlinked replies and rewrites single objects cleanly for encryption", () => {
    const base = buildMinimalPdf([
      "<< /Type /Annot /Subtype /Text /NM (parent-1) /Contents (Parent) /Rect [10 10 30 30] >>",
      "<< /Type /Annot /Subtype /Text /NM (reply-1) /Contents (Reply) /Rect [10 10 30 30] >>",
    ]);
    const parent = makeNote({ id: "parent-1", contents: "Parent" });
    const reply = makeNote({ id: "reply-1", inReplyTo: "parent-1", contents: "Reply" });
    const single = linkReplyAnnotationsDetailed(base, [parent, reply], {
      rewriteSingleObjects: true,
    });
    expect(single.linkedCount).toBe(1);
    expect(single.unlinkedReplyIds).toEqual([]);
    const singleText = decodeRawLatin1(single.bytes);
    expect(singleText.match(/^6 0 obj\b/gm)).toHaveLength(1);
    expect(singleText).toContain("/IRT 5 0 R /RT /R");

    // Missing child object when parent IS exportable must be reported as unlinked.
    const missing = makeNote({ id: "reply-missing", inReplyTo: "parent-1", contents: "Lost" });
    const failed = linkReplyAnnotationsDetailed(base, [parent, missing]);
    expect(failed.unlinkedReplyIds).toEqual(["reply-missing"]);

    // Encrypting the single-object rewrite succeeds cleanly across all supported modes.
    for (const algorithm of ["rc4-128", "aes-128", "aes-256"] as PdfEncryptionAlgorithm[]) {
      const enc = encryptPdfBytes(single.bytes, {
        userPassword: "user-pw",
        algorithm,
        permissions: { print: true, copy: false, modify: false, annotate: true },
      });
      const info = inspectPdfEncryption(enc.bytes);
      expect(info?.algorithm).toBe(algorithm);
      expect(info?.permissions).toEqual({
        print: true,
        copy: false,
        modify: false,
        annotate: true,
      });
    }
  });

  it("#1561: notifies caller with VellumError when encrypted reply links cannot be saved", () => {
    const plain = buildMinimalPdf([
      "<< /Type /Annot /Subtype /Text /NM (p-1) /Contents (P) /Rect [10 10 30 30] >>",
      "<< /Type /Annot /Subtype /Text /NM (r-1) /Contents (R) /Rect [10 10 30 30] >>",
    ]);
    const enc = encryptPdfBytes(plain, {
      userPassword: "user-pw",
      ownerPassword: "owner-pw",
      algorithm: "aes-128",
      permissions: { print: true, copy: false, modify: false, annotate: true },
    }).bytes;
    const parent = makeNote({ id: "p-1" });
    const reply = makeNote({ id: "r-1", inReplyTo: "p-1" });

    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const mockPdfium = {
      _malloc: () => 8,
      _free: () => {},
      _FPDF_SaveAsCopy: () => 1,
      addFunction: () => 1,
      removeFunction: () => {},
      HEAPU8: new Uint8Array(64),
      HEAP32: new Int32Array(16),
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    // Owner password cannot silently strip/overwrite the user password.
    expect(() =>
      finalizeSavedAnnotations(
        mockPdfium,
        1,
        enc,
        [parent, reply],
        new Map(),
        { includeAnnotations: true },
        "owner-pw",
      ),
    ).toThrowError(VellumError);

    // If FPDF_REMOVE_SECURITY leaves /Encrypt intact, throw instead of silently dropping /IRT.
    const stillEncPdfium = {
      ...mockPdfium,
      // biome-ignore lint/style/useNamingConvention: Mock PDFium C ABI symbols
      _FPDF_SaveAsCopy: (_doc: number, _st: number, _flags: number) => 1,
    } as unknown as PdfiumModule;
    expect(() =>
      finalizeSavedAnnotations(
        stillEncPdfium,
        1,
        enc,
        [parent, reply],
        new Map(),
        { includeAnnotations: true },
        "user-pw",
      ),
    ).toThrowError(VellumError);
  });

  it("#1625: marks page order changes and guards live removal tracking", () => {
    // When pages change, non-/NM entries are protected against stale index removal.
    const fakePdfium = {
      // biome-ignore lint/style/useNamingConvention: Mock PDFium C ABI symbols
      _FPDFPage_GetAnnotCount: () => 0,
    } as unknown as PdfiumModule;
    expect(importPdfAnnotationsIntoStore(fakePdfium, 0, [], {} as VellumCoreModule, 0)).toBe(0);
    markImportedAnnotPagesChanged(999_999);
    expect(getImportedPdfAnnotations(999_999)).toBeNull();
  });

  it.skipIf(!HAS_DUAL_WASM)(
    "#1625: restores rectangle, note, reply, highlight, ink & freeText on reopen and supports edit/delete without duplicates",
    async () => {
      const { pdfium, core } = await loadDualWasm();
      const baseBytes = buildMinimalPdf();
      const rect1 = makeRect("rect-1", 0.1, 0.15, { r: 37, g: 99, b: 235, a: 255 });
      const rectFill = makeRect(
        "rect-fill",
        0.5,
        0.15,
        { r: 220, g: 38, b: 38, a: 255 },
        { r: 254, g: 202, b: 202, a: 120 },
      );
      const parentNote = makeNote({
        id: "note-parent",
        author: "김태빈",
        status: "accepted",
        contents: "검토 부탁드립니다",
      });
      const replyNote = makeNote({
        id: "note-reply",
        author: "박지영",
        inReplyTo: "note-parent",
        status: "completed",
        contents: "확인했습니다",
      });
      const highlight: Annotation = {
        id: "hl-1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.4, width: 0.3, height: 0.04 },
        color: { r: 250, g: 204, b: 21, a: 255 },
        author: "Kim",
        createdAt: "2026-12-27T02:00:00Z",
        kind: { type: "highlight", quads: [{ x: 0.1, y: 0.4, width: 0.3, height: 0.04 }] },
      };
      const ink: Annotation = {
        id: "ink-1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.5, width: 0.2, height: 0.1 },
        color: { r: 16, g: 185, b: 129, a: 255 },
        author: "Kim",
        createdAt: "2026-12-27T02:00:00Z",
        kind: {
          type: "ink",
          strokeWidth: 3,
          strokes: [
            [
              { x: 0.1, y: 0.5 },
              { x: 0.2, y: 0.55 },
              { x: 0.3, y: 0.58 },
            ],
          ],
        },
      };
      const freeText: Annotation = {
        id: "ft-1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.7, width: 0.3, height: 0.06 },
        color: { r: 17, g: 24, b: 39, a: 255 },
        author: "Kim",
        createdAt: "2026-12-27T02:00:00Z",
        kind: { type: "freeText", text: "Header Note", fontSize: 14 },
      };

      const handle1 = loadPdfBytesHandle(pdfium, baseBytes);
      const doc1 = preparePdfDocument(pdfium, handle1, "sample.pdf", undefined, core);
      let saved1: Uint8Array;
      try {
        saved1 = new Uint8Array(
          bakeAnnotationsAndSave(
            pdfium,
            handle1.docHandle,
            doc1.info.pages,
            [rect1, rectFill, parentNote, replyNote, highlight, ink, freeText],
            { includeAnnotations: true },
          ),
        );
      } finally {
        clearImportedPdfAnnotations(doc1.storeHandle);
        core._vellum_rs_store_destroy(doc1.storeHandle);
        pdfium._FPDF_CloseDocument(handle1.docHandle);
        pdfium._free(handle1.dataPtr);
      }

      // Reopen in a fresh document + Rust store (simulates new viewer instance).
      const handle2 = loadPdfBytesHandle(pdfium, saved1);
      const doc2 = preparePdfDocument(pdfium, handle2, "saved1.pdf", undefined, core);
      let saved2: Uint8Array;
      try {
        const reopened = listStoreAnnotations(core, doc2.storeHandle);
        expect(reopened).toHaveLength(7);
        const byId = new Map(reopened.map((a) => [a.id, a]));
        expect(byId.get("rect-1")?.kind.type).toBe("rectangle");
        expect(byId.get("rect-1")?.color).toEqual({ r: 37, g: 99, b: 235, a: 255 });
        const restoredFill = byId.get("rect-fill");
        expect(restoredFill?.kind.type).toBe("rectangle");
        if (restoredFill?.kind.type === "rectangle") {
          expect(restoredFill.kind.fill?.r).toBe(254);
        }
        expect(byId.get("note-parent")?.author).toBe("김태빈");
        expect(byId.get("note-parent")?.status).toBe("accepted");
        expect(byId.get("note-reply")?.inReplyTo).toBe("note-parent");
        expect(byId.get("note-reply")?.author).toBe("박지영");
        expect(byId.get("note-reply")?.status).toBe("completed");
        expect(byId.get("hl-1")?.kind.type).toBe("highlight");
        expect(byId.get("ink-1")?.kind.type).toBe("ink");
        expect(byId.get("ft-1")?.kind.type).toBe("freeText");

        // Delete rect-1 (live sync drops count immediately) and add rect-2 -> save -> reopen.
        syncLivePdfAnnotationsRemoved(
          pdfium,
          handle2.docHandle,
          doc2.storeHandle,
          new Set(["rect-1"]),
          doc2.info.pages,
        );
        const rect2 = makeRect("rect-2", 0.2, 0.3);
        const nextList = [...reopened.filter((a) => a.id !== "rect-1"), rect2];
        saved2 = new Uint8Array(
          bakeAnnotationsAndSave(
            pdfium,
            handle2.docHandle,
            doc2.info.pages,
            nextList,
            { includeAnnotations: true },
            undefined,
            undefined,
            getImportedPdfAnnotations(doc2.storeHandle),
          ),
        );
      } finally {
        clearImportedPdfAnnotations(doc2.storeHandle);
        core._vellum_rs_store_destroy(doc2.storeHandle);
        pdfium._FPDF_CloseDocument(handle2.docHandle);
        pdfium._free(handle2.dataPtr);
      }

      const handle3 = loadPdfBytesHandle(pdfium, saved2);
      const doc3 = preparePdfDocument(pdfium, handle3, "saved2.pdf", undefined, core);
      try {
        const reopened2 = listStoreAnnotations(core, doc3.storeHandle);
        const ids = reopened2.map((a) => a.id).sort();
        expect(ids).toEqual([
          "ft-1",
          "hl-1",
          "ink-1",
          "note-parent",
          "note-reply",
          "rect-2",
          "rect-fill",
        ]);
      } finally {
        clearImportedPdfAnnotations(doc3.storeHandle);
        core._vellum_rs_store_destroy(doc3.storeHandle);
        pdfium._FPDF_CloseDocument(handle3.docHandle);
        pdfium._free(handle3.dataPtr);
      }
    },
  );

  it.skipIf(!HAS_DUAL_WASM)(
    "#1625: preserves unsupported /Link annotation while replacing editable annotations",
    async () => {
      const { pdfium, core } = await loadDualWasm();
      const baseWithLink = buildMinimalPdf(
        [
          "<< /Type /Annot /Subtype /Link /Rect [10 10 100 30] /A << /S /URI /URI (https://example.com) >> >>",
        ],
        "[5 0 R]",
      );
      const rect = makeRect("rect-only", 0.1, 0.2);
      const handle1 = loadPdfBytesHandle(pdfium, baseWithLink);
      const doc1 = preparePdfDocument(pdfium, handle1, "link.pdf", undefined, core);
      let saved: Uint8Array;
      try {
        expect(listStoreAnnotations(core, doc1.storeHandle)).toHaveLength(0);
        saved = new Uint8Array(
          bakeAnnotationsAndSave(pdfium, handle1.docHandle, doc1.info.pages, [rect], {
            includeAnnotations: true,
          }),
        );
      } finally {
        clearImportedPdfAnnotations(doc1.storeHandle);
        core._vellum_rs_store_destroy(doc1.storeHandle);
        pdfium._FPDF_CloseDocument(handle1.docHandle);
        pdfium._free(handle1.dataPtr);
      }

      const handle2 = loadPdfBytesHandle(pdfium, saved);
      const doc2 = preparePdfDocument(pdfium, handle2, "link2.pdf", undefined, core);
      let deletedSaved: Uint8Array;
      try {
        expect(listStoreAnnotations(core, doc2.storeHandle).map((a) => a.id)).toEqual([
          "rect-only",
        ]);
        deletedSaved = new Uint8Array(
          bakeAnnotationsAndSave(
            pdfium,
            handle2.docHandle,
            doc2.info.pages,
            [],
            { includeAnnotations: true },
            undefined,
            undefined,
            getImportedPdfAnnotations(doc2.storeHandle),
          ),
        );
      } finally {
        clearImportedPdfAnnotations(doc2.storeHandle);
        core._vellum_rs_store_destroy(doc2.storeHandle);
        pdfium._FPDF_CloseDocument(handle2.docHandle);
        pdfium._free(handle2.dataPtr);
      }

      const handle3 = loadPdfBytesHandle(pdfium, deletedSaved);
      const page = pdfium._FPDF_LoadPage(handle3.docHandle, 0);
      try {
        expect(pdfium._FPDFPage_GetAnnotCount(page)).toBe(1);
        const remaining = pdfium._FPDFPage_GetAnnot(page, 0);
        try {
          // Subtype 2 is /Link.
          expect(pdfium._FPDFAnnot_GetSubtype(remaining)).toBe(2);
        } finally {
          pdfium._FPDFPage_CloseAnnot(remaining);
        }
      } finally {
        pdfium._FPDF_ClosePage(page);
        pdfium._FPDF_CloseDocument(handle3.docHandle);
        pdfium._free(handle3.dataPtr);
      }
    },
  );

  it.skipIf(!HAS_DUAL_WASM)(
    "#1625: handles deleting external PDF annotations that lack /NM without index drift",
    async () => {
      const { pdfium, core } = await loadDualWasm();
      const pdfNoNm = buildMinimalPdf(
        [
          "<< /Type /Annot /Subtype /Square /Rect [50 600 150 700] /C [0 0 1] >>",
          "<< /Type /Annot /Subtype /Square /Rect [200 600 300 700] /C [1 0 0] >>",
        ],
        "[5 0 R 6 0 R]",
      );
      const handle1 = loadPdfBytesHandle(pdfium, pdfNoNm);
      const doc1 = preparePdfDocument(pdfium, handle1, "nonm.pdf", undefined, core);
      let saved: Uint8Array;
      try {
        const imported = listStoreAnnotations(core, doc1.storeHandle);
        expect(imported).toHaveLength(2);
        const firstId = imported[0]?.id ?? "";
        syncLivePdfAnnotationsRemoved(
          pdfium,
          handle1.docHandle,
          doc1.storeHandle,
          new Set([firstId]),
          doc1.info.pages,
        );
        const page = pdfium._FPDF_LoadPage(handle1.docHandle, 0);
        expect(pdfium._FPDFPage_GetAnnotCount(page)).toBe(1);
        pdfium._FPDF_ClosePage(page);
        saved = new Uint8Array(savePdfDocument(pdfium, handle1.docHandle));
      } finally {
        clearImportedPdfAnnotations(doc1.storeHandle);
        core._vellum_rs_store_destroy(doc1.storeHandle);
        pdfium._FPDF_CloseDocument(handle1.docHandle);
        pdfium._free(handle1.dataPtr);
      }
      const handle2 = loadPdfBytesHandle(pdfium, saved);
      const doc2 = preparePdfDocument(pdfium, handle2, "nonm2.pdf", undefined, core);
      try {
        const remaining = listStoreAnnotations(core, doc2.storeHandle);
        expect(remaining).toHaveLength(1);
        expect(remaining[0]?.color.r).toBe(255);
      } finally {
        clearImportedPdfAnnotations(doc2.storeHandle);
        core._vellum_rs_store_destroy(doc2.storeHandle);
        pdfium._FPDF_CloseDocument(handle2.docHandle);
        pdfium._free(handle2.dataPtr);
      }
    },
  );

  it.skipIf(!HAS_DUAL_WASM)(
    "#1561: preserves reply links (/IRT) and encryption settings across rc4-128, aes-128, and aes-256",
    async () => {
      const { pdfium, core } = await loadDualWasm();
      const base = buildMinimalPdf();
      const permissions = { print: true, copy: false, modify: false, annotate: true };
      const algorithms: PdfEncryptionAlgorithm[] = ["rc4-128", "aes-128", "aes-256"];
      for (const algorithm of algorithms) {
        const encrypted = encryptPdfBytes(base, {
          userPassword: "user-pw",
          ownerPassword: "owner-pw",
          algorithm,
          permissions,
        }).bytes;
        const parent = makeNote({
          id: `p-${algorithm}`,
          author: "김태빈",
          status: "accepted",
          contents: `Parent (${algorithm})`,
        });
        const reply = makeNote({
          id: `r-${algorithm}`,
          author: "이서연",
          inReplyTo: parent.id,
          status: "completed",
          contents: `답글 (${algorithm})`,
        });
        const handle1 = loadPdfBytesHandle(pdfium, encrypted, "user-pw");
        const doc1 = preparePdfDocument(pdfium, handle1, `${algorithm}.pdf`, undefined, core);
        let savedEncrypted: Uint8Array;
        try {
          savedEncrypted = new Uint8Array(
            bakeAnnotationsAndSave(
              pdfium,
              handle1.docHandle,
              doc1.info.pages,
              [parent, reply],
              { includeAnnotations: true },
              "user-pw",
            ),
          );
        } finally {
          clearImportedPdfAnnotations(doc1.storeHandle);
          core._vellum_rs_store_destroy(doc1.storeHandle);
          pdfium._FPDF_CloseDocument(handle1.docHandle);
          pdfium._free(handle1.dataPtr);
        }

        expect(hasTrailerEncryptBytes(savedEncrypted)).toBe(true);
        const encInfo = inspectPdfEncryption(savedEncrypted);
        expect(encInfo?.algorithm).toBe(algorithm);
        expect(encInfo?.permissions).toEqual(permissions);

        // Wrong password must fail to open.
        expect(() => loadPdfBytesHandle(pdfium, savedEncrypted, "wrong-pw")).toThrowError(
          VellumError,
        );

        // Reopen with user password and verify reply relationship & Korean metadata survived.
        const handle2 = loadPdfBytesHandle(pdfium, savedEncrypted, "user-pw");
        const doc2 = preparePdfDocument(
          pdfium,
          handle2,
          `${algorithm}-reopened.pdf`,
          undefined,
          core,
        );
        try {
          const reopened = listStoreAnnotations(core, doc2.storeHandle);
          expect(reopened).toHaveLength(2);
          const restoredParent = reopened.find((a) => a.id === parent.id);
          const restoredReply = reopened.find((a) => a.id === reply.id);
          expect(restoredParent?.author).toBe("김태빈");
          expect(restoredReply?.author).toBe("이서연");
          expect(restoredReply?.inReplyTo).toBe(parent.id);
          expect(restoredReply?.status).toBe("completed");
          if (restoredReply?.kind.type === "note") {
            expect(restoredReply.kind.contents).toBe(`답글 (${algorithm})`);
          }
        } finally {
          clearImportedPdfAnnotations(doc2.storeHandle);
          core._vellum_rs_store_destroy(doc2.storeHandle);
          pdfium._FPDF_CloseDocument(handle2.docHandle);
          pdfium._free(handle2.dataPtr);
        }

        // Also verify removeSecurity: true decrypts AND keeps the reply relationship.
        const handle3 = loadPdfBytesHandle(pdfium, savedEncrypted, "user-pw");
        const doc3 = preparePdfDocument(pdfium, handle3, `${algorithm}-dec.pdf`, undefined, core);
        let decrypted: Uint8Array;
        try {
          decrypted = new Uint8Array(
            bakeAnnotationsAndSave(
              pdfium,
              handle3.docHandle,
              doc3.info.pages,
              [parent, reply],
              { includeAnnotations: true, removeSecurity: true },
              "user-pw",
              undefined,
              getImportedPdfAnnotations(doc3.storeHandle),
            ),
          );
        } finally {
          clearImportedPdfAnnotations(doc3.storeHandle);
          core._vellum_rs_store_destroy(doc3.storeHandle);
          pdfium._FPDF_CloseDocument(handle3.docHandle);
          pdfium._free(handle3.dataPtr);
        }
        expect(hasTrailerEncryptBytes(decrypted)).toBe(false);
        const handle4 = loadPdfBytesHandle(pdfium, decrypted);
        const doc4 = preparePdfDocument(pdfium, handle4, `${algorithm}-plain.pdf`, undefined, core);
        try {
          const plainAnnots = listStoreAnnotations(core, doc4.storeHandle);
          expect(plainAnnots.find((a) => a.id === reply.id)?.inReplyTo).toBe(parent.id);
        } finally {
          clearImportedPdfAnnotations(doc4.storeHandle);
          core._vellum_rs_store_destroy(doc4.storeHandle);
          pdfium._FPDF_CloseDocument(handle4.docHandle);
          pdfium._free(handle4.dataPtr);
        }
      }
    },
  );
});
