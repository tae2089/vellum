import { describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { TiffDocumentAdapter } from "../src/adapters/tiff-adapter.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { tryLoadProgressiveViaAdapter } from "../src/engine-progressive.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";
import { WorkerProgressiveController } from "../src/worker/pdf-worker-progressive.js";
import { PdfWorkerClient } from "../src/worker/worker-client.js";

const enc = (s: string) => new TextEncoder().encode(s);

function makeSampleDocx(text: string): Uint8Array {
  return buildStoredZip([
    {
      name: "word/document.xml",
      data: enc(
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    },
  ]);
}

function makeSampleXlsx(value: string): Uint8Array {
  return buildStoredZip([
    {
      name: "xl/workbook.xml",
      data: enc(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: enc(
        `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${value}</t></is></c></row></sheetData></worksheet>`,
      ),
    },
  ]);
}

function makeMinimalTiff(w = 2, h = 2): Uint8Array {
  const buf = new ArrayBuffer(128);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8[0] = 0x49;
  u8[1] = 0x49;
  v.setUint16(2, 42, true);
  v.setUint32(4, 8, true);
  const off = 8;
  v.setUint16(off, 5, true);
  const setEntry = (idx: number, tag: number, type: number, count: number, val: number) => {
    const e = off + 2 + idx * 12;
    v.setUint16(e, tag, true);
    v.setUint16(e + 2, type, true);
    v.setUint32(e + 4, count, true);
    v.setUint32(e + 8, val, true);
  };
  setEntry(0, 256, 4, 1, w);
  setEntry(1, 257, 4, 1, h);
  setEntry(2, 258, 3, 1, 8);
  setEntry(3, 262, 3, 1, 1);
  setEntry(4, 273, 4, 1, 96);
  return u8;
}

describe("PR 7C — Progressive loading guards & adapter rollback", () => {
  it("#923 preserves active DOCX, XLSX, and TIFF state when a subsequent load fails", async () => {
    const docx = new DocxDocumentAdapter();
    await docx.load(
      {
        bytes: makeSampleDocx("Original DOCX"),
        fileName: "good.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {},
    );
    await expect(
      docx.load(
        {
          bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
          fileName: "bad.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        },
        {},
      ),
    ).rejects.toThrow();
    expect((await docx.getPageText(0)).fullText).toContain("Original DOCX");

    const xlsx = new XlsxDocumentAdapter();
    await xlsx.load(
      {
        bytes: makeSampleXlsx("OriginalCell"),
        fileName: "good.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      {},
    );
    await expect(
      xlsx.load(
        {
          bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9]),
          fileName: "bad.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
        {},
      ),
    ).rejects.toThrow();
    expect((await xlsx.getPageText(0)).fullText).toContain("OriginalCell");

    const tiff = new TiffDocumentAdapter();
    await tiff.load(
      { bytes: makeMinimalTiff(4, 3), fileName: "good.tif", mimeType: "image/tiff" },
      {},
    );
    await expect(
      tiff.load(
        { bytes: new Uint8Array([1, 2, 3, 4]), fileName: "bad.tif", mimeType: "image/tiff" },
        {},
      ),
    ).rejects.toThrow();
    const tiffState = tiff as unknown as { info: DocumentInfo | null; descriptors: unknown[] };
    expect(tiffState.descriptors).toHaveLength(1);
    expect(tiffState.info?.pages[0]?.width).toBe(4);
    expect(tiffState.info?.pages[0]?.height).toBe(3);
  });

  it("#877 aborts immediately when signal is pre-aborted & #880 skips progressive PDF adapter for non-PDF URLs", async () => {
    const loadProgressive = vi.fn<() => Promise<DocumentInfo>>();
    const pdfAdapter: DocumentAdapter & { loadProgressive: typeof loadProgressive } = {
      id: "pdf-wasm",
      canHandle: () => false,
      load: vi.fn(),
      renderPage: vi.fn(),
      getPageText: vi.fn(),
      search: vi.fn(),
      dispose: vi.fn(),
      loadProgressive,
    };

    const ac = new AbortController();
    ac.abort();
    await expect(
      tryLoadProgressiveViaAdapter(
        [pdfAdapter],
        "https://example.com/doc.pdf",
        {},
        {
          enableProgressiveStreaming: true,
          signal: ac.signal,
        },
      ),
    ).rejects.toThrow(/aborted/i);
    expect(loadProgressive).not.toHaveBeenCalled();

    const nonPdfRes = await tryLoadProgressiveViaAdapter(
      [pdfAdapter],
      "https://example.com/korean-sample.xlsx",
      {},
      { enableProgressiveStreaming: true },
    );
    expect(nonPdfRes).toBeNull();
    expect(loadProgressive).not.toHaveBeenCalled();

    loadProgressive.mockRejectedValueOnce(
      new Error("PDFium failed to open PDF document (error code 3)."),
    );
    const fallbackRes = await tryLoadProgressiveViaAdapter(
      [pdfAdapter],
      "https://example.com/document-without-ext",
      {},
      { enableProgressiveStreaming: true },
    );
    expect(fallbackRes).toBeNull();
  });

  it("#879 materializes progressive session before search/extract/links/text/layers ops", async () => {
    const ctrl = new WorkerProgressiveController();
    const fakeSession = {
      materializeFullBytes: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
      destroy: vi.fn(),
      getStats: () => ({
        active: true,
        linearized: true,
        totalBytes: 4,
        loadedBytes: 4,
        requestCount: 1,
        rangeSupported: true,
        fallbackToFullGet: false,
        firstPageReady: true,
      }),
    };
    (ctrl as unknown as { session: typeof fakeSession }).session = fakeSession;
    const runtime = {
      hasFullDocBytes: () => false,
      reloadPdfBytesPreservingState: vi.fn(),
    };
    await ctrl.maybeMaterialize(runtime as never, "search");
    expect(fakeSession.materializeFullBytes).toHaveBeenCalledTimes(1);
    expect(runtime.reloadPdfBytesPreservingState).toHaveBeenCalledTimes(1);
    expect(fakeSession.destroy).toHaveBeenCalledTimes(1);
  });

  it("#883 applies initTimeoutMs (not short requestTimeoutMs) to openProgressive", async () => {
    const terminate = vi.fn();
    class FakeWorker {
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      postMessage(msg: { id: number; type: string }) {
        setTimeout(() => {
          this.onmessage?.({
            data: {
              id: msg.id,
              ok: true,
              type: msg.type,
              document: {
                title: "Demo",
                mimeType: "application/pdf",
                pageCount: 1,
                pages: [],
                outline: [],
              },
              stats: {
                active: false,
                linearized: false,
                totalBytes: 10,
                loadedBytes: 10,
                requestCount: 1,
                rangeSupported: false,
                fallbackToFullGet: true,
                firstPageReady: true,
              },
            },
          });
        }, 120);
      }
      terminate() {
        terminate();
      }
    }
    vi.stubGlobal("Worker", FakeWorker);
    try {
      const client = new PdfWorkerClient({ requestTimeoutMs: 50, initTimeoutMs: 400 });
      const res = await client.openProgressive({
        url: "https://example.com/a.pdf",
        fileName: "a.pdf",
      });
      expect(res.document.pageCount).toBe(1);
      expect(terminate).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
