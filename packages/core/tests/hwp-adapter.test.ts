import { describe, expect, it, vi } from "vitest";
import { HwpWasmDocumentAdapter, type HwpWorkerClientLike } from "../src/adapters/hwp-adapter.js";
import type { DocumentInfo } from "../src/types.js";

function createMockClient(): HwpWorkerClientLike {
  const doc: DocumentInfo = {
    title: "sample.hwp",
    mimeType: "application/x-hwp",
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 793.7, height: 1122.5, rotation: 0 }],
    outline: [],
  };
  return {
    init: vi.fn().mockResolvedValue("rhwp-wasm"),
    open: vi.fn().mockResolvedValue(doc),
    renderPageSvg: vi.fn().mockResolvedValue('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    getPageText: vi.fn().mockResolvedValue({
      pageIndex: 0,
      pageWidth: 793.7,
      pageHeight: 1122.5,
      fullText: "한글 테스트",
      spans: [],
    }),
    search: vi.fn().mockResolvedValue({ query: "한글", matches: [] }),
    dispose: vi.fn(),
  };
}

describe("HwpWasmDocumentAdapter", () => {
  it("detects HWP, HML, and OLE2 CFB binaries", () => {
    const adapter = new HwpWasmDocumentAdapter(createMockClient());
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

    expect(adapter.canHandle("", "notice.hwp", new Uint8Array())).toBe(true);
    expect(adapter.canHandle("application/x-hwp", "doc.bin", new Uint8Array())).toBe(true);
    expect(adapter.canHandle("", "legacy.hml", new Uint8Array())).toBe(true);
    expect(adapter.canHandle("application/octet-stream", "unnamed.bin", ole2)).toBe(true);
    expect(adapter.canHandle("application/pdf", "report.pdf", new Uint8Array())).toBe(false);
    // In Node (no Worker global), .hwpx falls back to lightweight OfficeDocumentAdapter
    expect(adapter.canHandle("application/haansofthwpx", "report.hwpx", new Uint8Array())).toBe(
      false,
    );
  });

  it("loads, retrieves text, searches, and disposes through worker client", async () => {
    const client = createMockClient();
    const adapter = new HwpWasmDocumentAdapter(client);
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

    const info = await adapter.load(
      { bytes, fileName: "sample.hwp", mimeType: "application/x-hwp" },
      { assetsPath: "/vellum-assets" },
    );

    expect(client.init).toHaveBeenCalledWith("http://localhost/vellum-assets/wasm");
    expect(info.pageCount).toBe(1);
    expect((await adapter.getPageText(0)).fullText).toBe("한글 테스트");
    expect((await adapter.search("한글")).query).toBe("한글");

    adapter.dispose();
    expect(client.dispose).toHaveBeenCalledTimes(1);
  });
});
