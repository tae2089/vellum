import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";
import {
  applyHwpEditOperation,
  type HwpEditResult,
  type RhwpEditableDocument,
} from "../src/worker/hwp-edit-ops.js";
import type { HwpExportResult } from "../src/worker/hwp-export-ops.js";

function createInfo(pageCount = 1): DocumentInfo {
  return {
    title: "sample.hwp",
    mimeType: "application/x-hwp",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      width: 595,
      height: 842,
      rotation: 0,
    })),
  };
}

function createHwpAdapter() {
  const editResult: HwpEditResult = {
    op: "replaceParagraphText",
    pageCount: 2,
    pages: [
      { pageIndex: 0, width: 595, height: 842, rotation: 0 },
      { pageIndex: 1, width: 595, height: 842, rotation: 0 },
    ],
  };
  const exportResult: HwpExportResult = {
    format: "hwpx",
    bytes: new Uint8Array([1, 2, 3]),
    contentLoss: { items: [] },
    encrypted: false,
  };
  const pdfBytes = new Uint8Array([37, 80, 68, 70]);
  const applyEdit = vi.fn(async () => editResult);
  const exportDocument = vi.fn(async () => exportResult);
  const exportToPdfBytes = vi.fn(async () => pdfBytes);
  const adapter: DocumentAdapter & {
    applyEdit: typeof applyEdit;
    exportDocument: typeof exportDocument;
    exportToPdfBytes: typeof exportToPdfBytes;
  } = {
    id: "hwp-wasm",
    canHandle: () => true,
    load: async () => createInfo(1),
    renderPage: async () => {},
    getPageText: async () => ({ pageIndex: 0, fullText: "hello", spans: [] }),
    dispose: () => {},
    applyEdit,
    exportDocument,
    exportToPdfBytes,
  };
  return {
    adapter,
    applyEdit,
    exportDocument,
    exportToPdfBytes,
    editResult,
    exportResult,
    pdfBytes,
  };
}

describe("VellumEngine HWP editing and export", () => {
  it("delegates HWP edit/export/PDF export and refreshes DocumentInfo page table", async () => {
    const hwp = createHwpAdapter();
    const engine = new VellumEngine({ adapters: [hwp.adapter] });
    const initial = await engine.load(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), {
      fileName: "sample.hwp",
    });
    const listener = vi.fn();
    engine.subscribe(listener);

    const command = {
      op: "replaceParagraphText" as const,
      sectionIndex: 0,
      paraIndex: 0,
      text: "updated",
    };
    const editRes = await engine.applyHwpEdit(command);
    expect(hwp.applyEdit).toHaveBeenCalledWith(command);
    expect(editRes).toBe(hwp.editResult);
    const updated = engine.getState().document;
    expect(updated).not.toBe(initial);
    expect(updated?.pageCount).toBe(2);
    expect(updated?.pages).toHaveLength(2);
    expect(engine.isDocumentDirty()).toBe(true);
    expect(listener).toHaveBeenCalled();

    const exported = await engine.exportHwp({ format: "hwpx", includeReport: true });
    expect(hwp.exportDocument).toHaveBeenCalledWith({ format: "hwpx", includeReport: true });
    expect(exported).toBe(hwp.exportResult);
    expect(engine.isDocumentDirty()).toBe(false);

    const pdf = await engine.exportHwpPdf();
    expect(hwp.exportToPdfBytes).toHaveBeenCalledOnce();
    expect(pdf).toBe(hwp.pdfBytes);
  });

  it("throws PAGE_OPERATION_FAILED on adapters without HWP editing/export methods", async () => {
    const adapter: DocumentAdapter = {
      id: "plain-pdf",
      canHandle: () => true,
      load: async () => ({ ...createInfo(1), mimeType: "application/pdf", title: "plain.pdf" }),
      renderPage: async () => {},
      getPageText: async () => ({ pageIndex: 0, fullText: "", spans: [] }),
      dispose: () => {},
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([37, 80, 68, 70]), { fileName: "plain.pdf" });

    await expect(
      engine.applyHwpEdit({ op: "replaceParagraphText", sectionIndex: 0, paraIndex: 0, text: "x" }),
    ).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
    await expect(engine.exportHwp({ format: "hwpx" })).rejects.toMatchObject({
      code: "PAGE_OPERATION_FAILED",
    });
    await expect(engine.exportHwpPdf()).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
  });

  it("normalizes thrown raw JSON errors from @rhwp/core into VellumError", () => {
    const doc = {
      pageCount: () => 1,
      getPageInfo: () => "{}",
      renderPageSvg: () => "",
      getPageText: () => "",
      getParagraphLength: () => 5,
      insertMemo: () => {
        throw JSON.stringify({ ok: false, code: "memo_overlap", message: "이미 메모가 있는 범위" });
      },
    } as unknown as RhwpEditableDocument;

    expect(() =>
      applyHwpEditOperation(doc, {
        op: "insertMemo",
        sectionIndex: 0,
        paraIndex: 0,
        author: "검토자",
        text: "중복 메모",
      }),
    ).toThrow(/\[memo_overlap\]/);
  });
});
