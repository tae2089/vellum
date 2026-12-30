import { type DocumentInfo, type VellumEngine, VellumError } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PrintResult, printDocumentHighDpi } from "../src/controllers/print-controller.js";
import { formatPrintResultNotice } from "../src/controllers/print-interactive.js";
import {
  estimatePagePixels,
  estimatePrintPixelUsage,
  formatPageRangeSummary,
  parsePrintPageRange,
} from "../src/controllers/print-pixel-budget.js";

function makeDoc(pageCount: number, width = 600, height = 800): DocumentInfo {
  return {
    title: "Synthetic Report.pdf",
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      width,
      height,
      rotation: 0,
    })),
    outline: [],
  };
}

function setupPrintDom(options?: {
  useBlob?: boolean;
  missingFrameWindow?: boolean;
  canvasSizeOverride?: { width: number; height: number };
}) {
  const revokedUrls: string[] = [];
  const createdUrls: string[] = [];
  const printedHtmls: string[] = [];
  const canvases: Array<{ width: number; height: number }> = [];
  const iframeRemove = vi.fn();
  let urlCounter = 0;

  const origCreateObj = URL.createObjectURL;
  const origRevokeObj = URL.revokeObjectURL;
  if (options?.useBlob) {
    URL.createObjectURL = vi.fn(() => {
      urlCounter += 1;
      const url = `blob:test/page-${urlCounter}`;
      createdUrls.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });
  }

  vi.useFakeTimers();
  vi.stubGlobal("document", {
    title: "Host App",
    createElement: (tag: string) => {
      if (tag === "canvas") {
        const c: {
          width: number;
          height: number;
          getContext: () => null;
          toBlob?: (cb: (blob: Blob | null) => void, type?: string) => void;
          toDataURL: () => string;
        } = {
          width: 0,
          height: 0,
          getContext: () => null,
          toDataURL: () => `data:image/png;base64,PAGE_${canvases.length}`,
        };
        if (options?.useBlob) {
          c.toBlob = (cb) => cb(new Blob(["png"], { type: "image/png" }));
        }
        canvases.push(c);
        return c;
      }
      let html = "";
      return {
        style: {},
        setAttribute: vi.fn(),
        remove: iframeRemove,
        contentDocument: options?.missingFrameWindow
          ? null
          : {
              open: vi.fn(),
              write: (chunk: string) => {
                html += chunk;
              },
              close: vi.fn(),
            },
        contentWindow: options?.missingFrameWindow
          ? null
          : {
              focus: vi.fn(),
              print: () => printedHtmls.push(html),
            },
      };
    },
    body: { appendChild: vi.fn() },
  });

  const restore = () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (options?.useBlob) {
      URL.createObjectURL = origCreateObj;
      URL.revokeObjectURL = origRevokeObj;
    }
  };

  return { revokedUrls, createdUrls, printedHtmls, canvases, iframeRemove, restore };
}

function makeEngine(
  doc: DocumentInfo,
  renderHook?: (
    pageIndex: number,
    canvas: HTMLCanvasElement,
    scale: number,
  ) => Promise<void> | void,
) {
  const rendered: Array<{ pageIndex: number; scale: number }> = [];
  const engine = {
    getState: () => ({ loaded: true, document: doc, rotation: 0 }),
    listAnnotations: vi.fn(async () => []),
    renderPage: async (pageIndex: number, canvas: HTMLCanvasElement, opts: { scale: number }) => {
      rendered.push({ pageIndex, scale: opts.scale });
      const page = doc.pages?.[pageIndex];
      const w = page?.width ?? 600;
      const h = page?.height ?? 800;
      canvas.width = Math.max(1, Math.ceil(w * opts.scale));
      canvas.height = Math.max(1, Math.ceil(h * opts.scale));
      await renderHook?.(pageIndex, canvas, opts.scale);
    },
  } as unknown as VellumEngine;
  return { engine, rendered };
}

describe("Phase 97-2 print pixel budget (#1534)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("estimates pixel usage, swaps dimensions on 90/270 rotation, and computes safe downscale", () => {
    const doc = makeDoc(10, 600, 800);
    // At scale 2: each page is 1200 * 1600 = 1,920,000 px -> 10 pages = 19,200,000 px
    const est = estimatePrintPixelUsage(
      doc.pages,
      doc.pageCount,
      Array.from({ length: 10 }, (_, i) => i),
      2,
      0,
      { maxTotalPixels: 10_000_000, maxPagePixels: 5_000_000, minScale: 0.25 },
    );
    expect(est.estimatedTotalPixels).toBe(19_200_000);
    expect(est.exceedsBudget).toBe(true);
    expect(est.canFitByDownscale).toBe(true);
    expect(est.recommendedScale).toBeLessThan(2);
    expect(est.suggestedRangeAtRequestedScale).toBe("1-5");

    const checkAtRec = estimatePrintPixelUsage(
      doc.pages,
      doc.pageCount,
      Array.from({ length: 10 }, (_, i) => i),
      est.recommendedScale,
      0,
      { maxTotalPixels: 10_000_000, maxPagePixels: 5_000_000, minScale: 0.25 },
    );
    expect(checkAtRec.exceedsBudget).toBe(false);

    // Rotation swaps width/height (pixel count stays identical for rectangles, metadata swaps)
    expect(
      estimatePagePixels({ pageIndex: 0, width: 500, height: 1000, rotation: 0 }, 1.5, 90),
    ).toBe(1500 * 750);
  });

  it("detects when even minScale exceeds the budget and computes maxPagesAtMinScale", () => {
    const doc = makeDoc(20, 1000, 1000);
    // At minScale 0.5: 500 * 500 = 250,000 px per page -> 20 pages = 5,000,000 px > 1,000,000
    const est = estimatePrintPixelUsage(
      doc.pages,
      doc.pageCount,
      Array.from({ length: 20 }, (_, i) => i),
      2,
      0,
      { maxTotalPixels: 1_000_000, maxPagePixels: 1_000_000, minScale: 0.5 },
    );
    expect(est.canFitByDownscale).toBe(false);
    expect(est.maxPagesAtMinScale).toBe(4);
  });

  it("parses and formats print page ranges safely", () => {
    expect(parsePrintPageRange("1-3, 5, 2, 7-8", 10)).toEqual({
      pageIndices: [0, 1, 2, 4, 6, 7],
    });
    expect(formatPageRangeSummary([0, 1, 2, 4, 5, 7])).toBe("1-3, 5-6, 8");
    expect(parsePrintPageRange("   ", 5)).toEqual({ error: "empty" });
    expect(parsePrintPageRange("3-1", 5)).toEqual({ error: "syntax" });
    expect(parsePrintPageRange("1-abc", 5)).toEqual({ error: "syntax" });
    expect(parsePrintPageRange("0-2", 5)).toEqual({ error: "outOfRange" });
    expect(parsePrintPageRange("1-6", 5)).toEqual({ error: "outOfRange" });
  });

  it("auto-downscales when over budget and emits scaleReduced metadata", async () => {
    const dom = setupPrintDom({ useBlob: true });
    try {
      const doc = makeDoc(6, 500, 500); // scale 2 = 6 * 1,000,000 = 6MP
      const { engine, rendered } = makeEngine(doc);
      let result: PrintResult | undefined;
      const released: number[] = [];

      const job = printDocumentHighDpi(engine, {
        scale: 2,
        pixelBudget: { maxTotalPixels: 2_500_000, maxPagePixels: 2_000_000, minScale: 0.5 },
        onResult: (r) => {
          result = r;
        },
        onAssetsReleased: (c) => released.push(c),
      });
      await vi.runAllTimersAsync();
      const printedCount = await job;

      expect(printedCount).toBe(6);
      expect(rendered.every((r) => r.scale < 2)).toBe(true);
      expect(result?.scaleReduced).toBe(true);
      expect(result?.isPartial).toBe(false);
      expect(result?.totalPixels).toBeLessThanOrEqual(2_500_000);
      expect(dom.createdUrls).toHaveLength(6);
      expect(dom.revokedUrls).toEqual(dom.createdUrls);
      expect(released).toEqual([6]);
      expect(dom.canvases[0]?.width).toBe(0);
      expect(dom.canvases[0]?.height).toBe(0);
      expect(dom.iframeRemove).toHaveBeenCalledTimes(1);
    } finally {
      dom.restore();
    }
  });

  it("supports cap-pages and notifies partial print (ko & en)", async () => {
    const dom = setupPrintDom({ useBlob: true });
    try {
      const doc = makeDoc(6, 500, 500); // scale 2 = 1MP per page
      const { engine, rendered } = makeEngine(doc);
      const onPartialPrint = vi.fn();

      const job = printDocumentHighDpi(engine, {
        scale: 2,
        budgetOverflowMode: "cap-pages",
        pixelBudget: { maxTotalPixels: 3_000_000, maxPagePixels: 2_000_000 },
        onPartialPrint,
      });
      await vi.runAllTimersAsync();
      const printedCount = await job;

      expect(printedCount).toBe(3);
      expect(rendered.map((r) => r.pageIndex)).toEqual([0, 1, 2]);
      expect(onPartialPrint).toHaveBeenCalledTimes(1);
      const partial = onPartialPrint.mock.calls[0]?.[0] as PrintResult;
      expect(partial.isPartial).toBe(true);
      expect(partial.partialReason).toBe("pixel-budget");
      expect(partial.pageRangeSummary).toBe("1-3");

      const ko = formatPrintResultNotice(partial, "ko");
      const en = formatPrintResultNotice(partial, "en");
      expect(ko?.message).toContain("6쪽 중 3쪽");
      expect(ko?.message).toContain("1-3");
      expect(en?.message).toContain("3 of 6 pages");
      expect(en?.message).toContain("pages 1-3");
    } finally {
      dom.restore();
    }
  });

  it("throws VellumError when budgetOverflowMode is error", async () => {
    const doc = makeDoc(5, 600, 800);
    const { engine } = makeEngine(doc);
    await expect(
      printDocumentHighDpi(engine, {
        scale: 2,
        budgetOverflowMode: "error",
        pixelBudget: { maxTotalPixels: 1_000_000 },
      }),
    ).rejects.toThrow(VellumError);
  });

  it("lets onBudgetExceeded choose page range and notifies partial-range print", async () => {
    const dom = setupPrintDom({ useBlob: true });
    try {
      const doc = makeDoc(8, 500, 500);
      const { engine, rendered } = makeEngine(doc);
      const onPartialPrint = vi.fn();

      const job = printDocumentHighDpi(engine, {
        scale: 2,
        pixelBudget: { maxTotalPixels: 2_500_000 },
        onBudgetExceeded: () => ({ strategy: "range", pageIndices: [1, 3], scale: 2 }),
        onPartialPrint,
      });
      await vi.runAllTimersAsync();
      expect(await job).toBe(2);
      expect(rendered.map((r) => r.pageIndex)).toEqual([1, 3]);
      expect(onPartialPrint).toHaveBeenCalledTimes(1);
      const partial = onPartialPrint.mock.calls[0]?.[0] as PrintResult;
      expect(partial.partialReason).toBe("page-range");
      expect(partial.pageRangeSummary).toBe("2, 4");
      expect(formatPrintResultNotice(partial, "ko")?.message).toContain("2, 4");
      expect(formatPrintResultNotice(partial, "en")?.message).toContain("2, 4");
    } finally {
      dom.restore();
    }
  });

  it("enforces dynamic runtime pixel cap when rendered canvas exceeds metadata", async () => {
    const dom = setupPrintDom({ useBlob: true });
    try {
      // Metadata pretends tiny pages, adapter actually paints 1000x1000 = 1MP each
      const doc = makeDoc(5, 100, 100);
      const { engine } = makeEngine(doc, (_idx, canvas) => {
        canvas.width = 1000;
        canvas.height = 1000;
      });
      const onPartialPrint = vi.fn();

      const job = printDocumentHighDpi(engine, {
        scale: 1,
        pixelBudget: { maxTotalPixels: 2_500_000, maxPagePixels: 2_000_000 },
        onPartialPrint,
      });
      await vi.runAllTimersAsync();
      expect(await job).toBe(2);
      expect(onPartialPrint).toHaveBeenCalledTimes(1);
      expect(onPartialPrint.mock.calls[0]?.[0]?.partialReason).toBe("pixel-budget");
      expect(dom.revokedUrls).toEqual(dom.createdUrls);
      expect(dom.createdUrls).toHaveLength(2);
    } finally {
      dom.restore();
    }
  });

  it("cancels mid-preparation via AbortSignal and releases already-rendered object URLs", async () => {
    const dom = setupPrintDom({ useBlob: true });
    try {
      const doc = makeDoc(5, 400, 400);
      const abort = new AbortController();
      let result: PrintResult | undefined;
      const { engine, rendered } = makeEngine(doc, (pageIndex) => {
        if (pageIndex === 1) abort.abort();
      });

      const job = printDocumentHighDpi(engine, {
        scale: 1,
        signal: abort.signal,
        onResult: (r) => {
          result = r;
        },
      });
      await vi.runAllTimersAsync();
      expect(await job).toBe(0);
      expect(rendered.map((r) => r.pageIndex)).toEqual([0, 1]);
      expect(result?.status).toBe("cancelled");
      expect(dom.printedHtmls).toHaveLength(0);
      expect(dom.createdUrls).toHaveLength(1);
      expect(dom.revokedUrls).toEqual(dom.createdUrls);
      expect(dom.canvases[0]?.width).toBe(0);
      expect(dom.canvases[0]?.height).toBe(0);
    } finally {
      dom.restore();
    }
  });

  it("releases already-rendered object URLs on render error and missing iframe window", async () => {
    const domErr = setupPrintDom({ useBlob: true });
    try {
      const doc = makeDoc(4, 300, 300);
      const { engine } = makeEngine(doc, (pageIndex) => {
        if (pageIndex === 2) throw new Error("boom");
      });
      await expect(printDocumentHighDpi(engine, { scale: 1 })).rejects.toThrow("boom");
      expect(domErr.createdUrls).toHaveLength(2);
      expect(domErr.revokedUrls).toEqual(domErr.createdUrls);
      expect(domErr.canvases[0]?.width).toBe(0);
    } finally {
      domErr.restore();
    }

    const domNoFrame = setupPrintDom({ useBlob: true, missingFrameWindow: true });
    try {
      const doc = makeDoc(2, 300, 300);
      const { engine } = makeEngine(doc);
      expect(await printDocumentHighDpi(engine, { scale: 1 })).toBe(0);
      expect(domNoFrame.createdUrls).toHaveLength(2);
      expect(domNoFrame.revokedUrls).toEqual(domNoFrame.createdUrls);
      expect(domNoFrame.iframeRemove).toHaveBeenCalledTimes(1);
    } finally {
      domNoFrame.restore();
    }
  });

  it("returns cancelled immediately when pre-aborted or cancelled in onBudgetExceeded", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const doc = makeDoc(4, 500, 500);
    const { engine, rendered } = makeEngine(doc);
    let status: string | undefined;

    expect(
      await printDocumentHighDpi(engine, {
        signal: preAborted.signal,
        onResult: (r) => {
          status = r.status;
        },
      }),
    ).toBe(0);
    expect(status).toBe("cancelled");
    expect(rendered).toHaveLength(0);

    expect(
      await printDocumentHighDpi(engine, {
        pixelBudget: { maxTotalPixels: 100_000 },
        onBudgetExceeded: () => ({ strategy: "cancel" }),
        onResult: (r) => {
          status = r.status;
        },
      }),
    ).toBe(0);
    expect(status).toBe("cancelled");
    expect(rendered).toHaveLength(0);
  });
});
