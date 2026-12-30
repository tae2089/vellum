import { HwpWasmDocumentAdapter } from "@vellum/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { triggerAttachmentDownload } from "../src/components/attachment-panel.js";
import { createAnnotationId } from "../src/controllers/annotation-filter.js";
import { downloadBlob } from "../src/controllers/document-io.js";
import { PageCacheController } from "../src/controllers/page-cache-controller.js";

describe("PR 17 UI cache, CSPRNG IDs, and object URL cleanup (#962, #963, #975)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("evicts LRU pages based on both page count and estimated RGBA memory budget (#962)", () => {
    const cache = new PageCacheController(10, 100 * 100 * 4 * 2); // budget for two 100x100 pages
    const mk = (w: number, h: number) => ({ width: w, height: h });

    expect(cache.markRendered(0, mk(100, 100))).toEqual([]);
    expect(cache.markRendered(1, mk(100, 100))).toEqual([]);
    expect(cache.getEstimatedMemoryBytes()).toBe(80_000);

    // Inserting page 2 exceeds byte budget -> evicts LRU page 0.
    expect(cache.markRendered(2, mk(100, 100))).toEqual([0]);
    expect(cache.getEstimatedMemoryBytes()).toBe(80_000);

    // Protected pages are kept during overflow, then evicted when unprotected.
    const protectedSet = new Set([1, 2, 3]);
    expect(cache.markRendered(3, mk(100, 100), protectedSet)).toEqual([]);
    expect(cache.getEstimatedMemoryBytes()).toBe(120_000);
    expect(cache.setMemoryBudget(80_000)).toEqual([1]);
    expect(cache.getEstimatedMemoryBytes()).toBe(80_000);

    // Replace existing page updates byte total accurately.
    expect(cache.markRendered(2, mk(50, 50))).toEqual([]);
    expect(cache.getEstimatedMemoryBytes()).toBe(50 * 50 * 4 + 100 * 100 * 4);
    cache.clear();
    expect(cache.getEstimatedMemoryBytes()).toBe(0);
  });

  it("revokes object URLs after download, attachment download, and HWP render (#963)", async () => {
    vi.useFakeTimers();
    const created: string[] = [];
    const revoked: string[] = [];
    let seq = 0;
    const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const u = `blob:vellum-test/${++seq}`;
      created.push(u);
      return u;
    });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => {
      revoked.push(u);
    });
    expect(createSpy).toBeDefined();
    expect(revokeSpy).toBeDefined();
    const fakeAnchor = {
      href: "",
      download: "",
      style: { display: "" },
      click: vi.fn(),
    };
    vi.stubGlobal("document", {
      createElement: () => fakeAnchor,
      body: {
        appendChild: vi.fn(),
        removeChild: vi.fn(),
      },
    });

    downloadBlob(new Uint8Array([1, 2, 3]), "application/pdf", "demo.pdf");
    expect(created).toEqual(["blob:vellum-test/1"]);
    expect(revoked).toEqual(["blob:vellum-test/1"]);

    triggerAttachmentDownload({
      id: "att-1",
      fileName: "a.txt",
      mimeType: "text/plain",
      size: 1,
      description: "",
      data: new Uint8Array([65]),
      compressed: false,
    });
    triggerAttachmentDownload({
      id: "att-2",
      fileName: "b.txt",
      mimeType: "text/plain",
      size: 1,
      description: "",
      data: new Uint8Array([66]),
      compressed: false,
    });
    expect(revoked).toEqual(["blob:vellum-test/1"]);
    vi.advanceTimersByTime(30_000);
    expect(revoked).toEqual(["blob:vellum-test/1", "blob:vellum-test/2", "blob:vellum-test/3"]);

    // HWP adapter revokes blob URL even when image loading fails.
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => this.onerror?.());
        }
      },
    );
    const adapter = new HwpWasmDocumentAdapter({
      init: async () => "ok",
      open: async () => ({
        title: "t.hwp",
        mimeType: "application/x-hwp",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 100, height: 100, rotation: 0 }],
        outline: [],
      }),
      renderPageSvg: async () => "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
      getPageText: async () => ({
        pageIndex: 0,
        pageWidth: 100,
        pageHeight: 100,
        fullText: "",
        spans: [],
      }),
      search: async (query) => ({ query, matches: [] }),
      dispose: () => undefined,
    });
    await adapter.load(
      { bytes: new Uint8Array([1]), fileName: "t.hwp", mimeType: "application/x-hwp" },
      {},
    );
    const fakeCanvas = {
      width: 0,
      height: 0,
      style: { width: "", height: "" },
      getContext: () => ({
        save: vi.fn(),
        restore: vi.fn(),
        fillRect: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        drawImage: vi.fn(),
        fillStyle: "",
      }),
    } as unknown as HTMLCanvasElement;
    await expect(adapter.renderPage(0, fakeCanvas, { scale: 1 })).rejects.toThrow(/SVG/i);
    expect(revoked).toContain("blob:vellum-test/4");
  });

  it("generates annotation IDs via randomUUID, getRandomValues fallback, or custom generator (#975)", () => {
    expect(createAnnotationId("note", () => "custom-123")).toBe("note-custom-123");

    const origCrypto = globalThis.crypto;
    try {
      vi.stubGlobal("crypto", {
        getRandomValues: (arr: Uint8Array) => {
          arr.fill(0xab);
          return arr;
        },
      });
      expect(createAnnotationId("ink")).toBe(`ink-${"ab".repeat(16)}`);

      vi.stubGlobal("crypto", undefined);
      expect(() => createAnnotationId("ink")).toThrow(/secure random/i);
    } finally {
      vi.stubGlobal("crypto", origCrypto);
    }
  });
});
