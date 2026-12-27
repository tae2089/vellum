import { describe, expect, it, vi } from "vitest";
import { HwpWasmDocumentAdapter } from "../src/adapters/hwp-adapter.js";
import {
  applyHwpEditOperation,
  createBlankHwpDocument,
  type RhwpEditableDocument,
} from "../src/worker/hwp-edit-ops.js";
import {
  convertHwpPagesToPdfBytes,
  exportHwpDocument,
  type RhwpDocumentExportHandle,
} from "../src/worker/hwp-export-ops.js";

describe("Phase 42: @rhwp/core HWP editing, export & PDF conversion", () => {
  it("dispatches editing operations and invalidates render caches", () => {
    const clearSpy = vi.fn();
    const insertParaSpy = vi.fn();
    const insertTextSpy = vi.fn();
    const charFmtSpy = vi.fn();
    const paraFmtSpy = vi.fn();
    const tableSpy = vi.fn();
    const memoSpy = vi.fn();
    const doc: RhwpEditableDocument = {
      pageCount: () => 2,
      getPageInfo: () => JSON.stringify({ width: 595, height: 842 }),
      renderPageSvg: () => "<svg/>",
      getPageText: () => "한글",
      clearRenderCaches: clearSpy,
      getParagraphLength: () => 5,
      insertParagraph: insertParaSpy,
      insertText: insertTextSpy,
      applyCharFormat: charFmtSpy,
      applyParaFormat: paraFmtSpy,
      createTable: tableSpy,
      insertMemo: memoSpy,
    };

    const blank = createBlankHwpDocument({ createBlankDocument: () => doc });
    expect(
      applyHwpEditOperation(blank, {
        op: "insertParagraph",
        sectionIndex: 0,
        paraIndex: 0,
        text: "안녕하세요",
      }).pageCount,
    ).toBe(2);
    applyHwpEditOperation(blank, {
      op: "applyCharFormat",
      sectionIndex: 0,
      paraIndex: 0,
      start: 0,
      end: 5,
      format: { bold: true },
    });
    applyHwpEditOperation(blank, {
      op: "applyParaFormat",
      sectionIndex: 0,
      paraIndex: 0,
      format: { align: "center" },
    });
    applyHwpEditOperation(blank, {
      op: "createTable",
      sectionIndex: 0,
      paraIndex: 1,
      rows: 2,
      cols: 3,
    });
    applyHwpEditOperation(blank, {
      op: "insertMemo",
      sectionIndex: 0,
      paraIndex: 0,
      author: "tester",
      text: "검토 필요",
    });

    expect(insertParaSpy).toHaveBeenCalledWith(0, 0);
    expect(insertTextSpy).toHaveBeenCalledWith(0, 0, 0, "안녕하세요");
    expect(charFmtSpy).toHaveBeenCalledTimes(1);
    expect(paraFmtSpy).toHaveBeenCalledTimes(1);
    expect(tableSpy).toHaveBeenCalledWith(0, 1, 0, 2, 3);
    expect(memoSpy).toHaveBeenCalledWith(
      0,
      0,
      0,
      5,
      JSON.stringify({ author: "tester", text: "검토 필요" }),
    );
    expect(clearSpy).toHaveBeenCalledTimes(5);
  });

  it("exports HWP/HWPX/HML with password and always frees DocumentExport handles", () => {
    const freeSpy = vi.fn();
    const makeHandle = (): RhwpDocumentExportHandle => ({
      takeBytes: () => new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      contentLoss: () => JSON.stringify({ warnings: ["custom-macro-dropped"] }),
      free: freeSpy,
    });
    const doc = {
      exportHwpWithPassword: vi.fn(() => new Uint8Array([1, 2, 3])),
      exportHwpxWithReport: vi.fn(() => makeHandle()),
      exportHml: vi.fn(() => "<HWPML/>"),
    };

    const hwpEnc = exportHwpDocument(doc, { format: "hwp", password: "secret" });
    expect(Array.from(hwpEnc.bytes)).toEqual([1, 2, 3]);
    expect(doc.exportHwpWithPassword).toHaveBeenCalledWith("secret");

    const hwpxRep = exportHwpDocument(doc, { format: "hwpx", includeReport: true });
    expect(hwpxRep.bytes.byteLength).toBe(4);
    expect(hwpxRep.contentLoss?.items).toEqual(["custom-macro-dropped"]);
    expect(freeSpy).toHaveBeenCalledTimes(1);

    const hml = exportHwpDocument(doc, { format: "hml" });
    expect(new TextDecoder().decode(hml.bytes)).toBe("<HWPML/>");

    // Verify free() still runs when takeBytes() throws.
    const throwFree = vi.fn();
    expect(() =>
      exportHwpDocument(
        {
          exportHwpxWithReport: () => ({
            takeBytes: () => {
              throw new Error("boom");
            },
            contentLoss: () => "[]",
            free: throwFree,
          }),
        },
        { format: "hwpx", includeReport: true },
      ),
    ).toThrow("boom");
    expect(throwFree).toHaveBeenCalledTimes(1);
  });

  it("converts HWP pages to valid PDF 1.4 bytes via HwpWasmDocumentAdapter", async () => {
    const pdfBytes = convertHwpPagesToPdfBytes([
      { width: 595, height: 842, text: "Page One\nHello Vellum" },
      { width: 595, height: 842, text: "Page Two" },
    ]);
    const pdfStr = new TextDecoder().decode(pdfBytes);
    expect(pdfStr.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfStr).toContain("/Count 2");
    expect(pdfStr).toContain("Hello Vellum");

    const adapter = new HwpWasmDocumentAdapter({
      init: async () => "rhwp-mock",
      open: async () => ({
        title: "sample.hwp",
        mimeType: "application/x-hwp",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
        outline: [],
      }),
      renderPageSvg: async () => "<svg/>",
      getPageText: async () => ({
        pageIndex: 0,
        pageWidth: 595,
        pageHeight: 842,
        fullText: "Converted HWP",
        spans: [],
      }),
      search: async (q) => ({ query: q, matches: [] }),
      exportDocument: async () => ({
        format: "hwpx",
        bytes: new Uint8Array([9, 8]),
        contentLoss: null,
        encrypted: false,
      }),
      dispose: () => {},
    });
    await adapter.load(
      { bytes: new Uint8Array([1]), fileName: "sample.hwp", mimeType: "application/x-hwp" },
      {},
    );
    const saved = await adapter.saveDocument();
    expect(Array.from(saved)).toEqual([9, 8]);
    const exportedPdf = await adapter.exportToPdfBytes();
    expect(new TextDecoder().decode(exportedPdf)).toContain("Converted HWP");
  });
});
