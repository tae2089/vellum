import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { resolveDocumentSourceWithProgressive } from "../src/engine-progressive.js";
import { VellumError } from "../src/errors.js";
import { computeVisibleTiles, makeTileKey } from "../src/tile-scheduler.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function makeCanvas(): { canvas: HTMLCanvasElement; putImageData: ReturnType<typeof vi.fn> } {
  const putImageData = vi.fn();
  const canvas = {
    width: 300,
    height: 150,
    style: { width: "", height: "" },
    getContext: () => ({ putImageData }),
  } as unknown as HTMLCanvasElement;
  return { canvas, putImageData };
}

function makeFakeImageData(): typeof ImageData {
  return class FakeImageData {
    constructor(
      public data: Uint8ClampedArray,
      public width: number,
      public height: number,
    ) {
      if (data.byteLength !== width * height * 4) {
        throw new RangeError(
          `Failed to construct 'ImageData': The input data length is not equal to (4 * width * height).`,
        );
      }
    }
  } as unknown as typeof ImageData;
}

describe("Batch 24 — High-zoom tile cache & progressive loader regressions (#633-#639)", () => {
  const origFetch = globalThis.fetch;
  const origImageData = globalThis.ImageData;

  afterEach(() => {
    globalThis.fetch = origFetch;
    globalThis.ImageData = origImageData;
    vi.restoreAllMocks();
  });

  it("#633 clears tile cache on sequential load() and ignores late-resolving stale tiles", async () => {
    globalThis.ImageData = makeFakeImageData();
    let resolveStaleTile: ((v: { pixels: Uint8ClampedArray<ArrayBuffer> }) => void) | null = null;

    const renderTile = vi.fn((req: { tileWidth: number; tileHeight: number }) => {
      if (!resolveStaleTile) {
        return new Promise<{ pixels: Uint8ClampedArray<ArrayBuffer> }>((resolve) => {
          resolveStaleTile = resolve;
        });
      }
      const pixels = new Uint8ClampedArray(req.tileWidth * req.tileHeight * 4);
      pixels.fill(200);
      return Promise.resolve({ pixels });
    });

    const adapter = new PdfWasmDocumentAdapter();
    Object.assign(adapter, {
      loaded: true,
      pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
      workerClient: {
        init: vi.fn(async () => undefined),
        open: vi.fn(async () => ({
          title: "doc-2",
          mimeType: "application/pdf",
          pageCount: 1,
          pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
          outline: [],
        })),
        renderTile,
        dispose: vi.fn(),
      },
    });

    const { canvas: staleCanvas, putImageData: stalePut } = makeCanvas();
    const stalePromise = adapter.renderPageTiles(
      0,
      staleCanvas,
      { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
      { scale: 3, rotation: 0, devicePixelRatio: 1, overscan: 0 },
    );
    await Promise.resolve();

    // Load a second document on the same adapter while doc-1's tile is still in flight
    await adapter.load(
      {
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
        fileName: "doc2.pdf",
        mimeType: "application/pdf",
      },
      { assetsPath: "/vellum-assets" },
    );
    expect(adapter.tileCacheSize).toBe(0);

    // Now doc-1's stale tile resolves; it must NOT populate tileCache or paint staleCanvas
    const stalePixels = new Uint8ClampedArray(512 * 512 * 4);
    stalePixels.fill(99);
    resolveStaleTile?.({ pixels: stalePixels });
    await stalePromise;
    expect(adapter.tileCacheSize).toBe(0);
    expect(stalePut).not.toHaveBeenCalled();

    // Rendering doc-2 populates tileCache with doc-2 pixels
    const { canvas: freshCanvas, putImageData: freshPut } = makeCanvas();
    await adapter.renderPageTiles(
      0,
      freshCanvas,
      { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
      { scale: 3, rotation: 0, devicePixelRatio: 1, overscan: 0 },
    );
    expect(adapter.tileCacheSize).toBeGreaterThan(0);
    expect(freshPut).toHaveBeenCalled();
  });

  it("#635 includes tileSize in makeTileKey so 512 -> 256 tileSize switch never throws ImageData error", async () => {
    globalThis.ImageData = makeFakeImageData();
    const k512 = makeTileKey(0, 0, 0, 3, 0, 1800, 2400, 512);
    const k256 = makeTileKey(0, 0, 0, 3, 0, 1800, 2400, 256);
    expect(k512).not.toBe(k256);

    const tiles512 = computeVisibleTiles(
      0,
      1800,
      2400,
      { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
      3,
      { tileSize: 512, overscan: 0 },
    );
    const tiles256 = computeVisibleTiles(
      0,
      1800,
      2400,
      { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
      3,
      { tileSize: 256, overscan: 0 },
    );
    expect(tiles512[0]?.key).not.toBe(tiles256[0]?.key);

    const adapter = new PdfWasmDocumentAdapter();
    Object.assign(adapter, {
      loaded: true,
      pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
      workerClient: {
        renderTile: vi.fn(async (req: { tileWidth: number; tileHeight: number }) => ({
          pixels: new Uint8ClampedArray(req.tileWidth * req.tileHeight * 4),
        })),
      },
    });
    const { canvas } = makeCanvas();

    await adapter.renderPageTiles(
      0,
      canvas,
      { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
      { scale: 3, rotation: 0, devicePixelRatio: 1, tileSize: 512, overscan: 0 },
    );
    await expect(
      adapter.renderPageTiles(
        0,
        canvas,
        { scrollLeft: 0, scrollTop: 0, width: 256, height: 256 },
        { scale: 3, rotation: 0, devicePixelRatio: 1, tileSize: 256, overscan: 0 },
      ),
    ).resolves.toBeGreaterThan(0);
  });

  it("#636 discards partial 206 chunks when server switches to HTTP 200 mid-load", async () => {
    const versionA = new Uint8Array(2048).fill(0x41); // 'A'
    const versionB = new Uint8Array(2048).fill(0x42); // 'B'

    globalThis.fetch = vi.fn(async (_input, init) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "accept-ranges": "bytes",
            "content-length": "2048",
            "content-type": "application/pdf",
            etag: '"A"',
          },
        });
      }
      const range = new Headers(init?.headers).get("range");
      if (range === "bytes=0-1023") {
        return new Response(versionA.slice(0, 1024), {
          status: 206,
          headers: {
            "content-range": "bytes 0-1023/2048",
            "content-type": "application/pdf",
            etag: '"A"',
          },
        });
      }
      // Mid-load version switch: second chunk returns full HTTP 200 of version B
      return new Response(versionB, {
        status: 200,
        headers: {
          "content-length": "2048",
          "content-type": "application/pdf",
          etag: '"B"',
        },
      });
    });

    const loaded = await resolveDocumentSourceWithProgressive("https://example.test/doc.pdf", {
      enableProgressiveStreaming: true,
      rangeChunkSize: 1024,
      rangeConcurrency: 1,
    });
    expect(loaded.bytes.byteLength).toBe(2048);
    expect(loaded.bytes.every((b) => b === 0x42)).toBe(true);
  });

  it("#636 handles mid-load HTTP 200 switch when new document is shorter than offset", async () => {
    const versionA = new Uint8Array(2048).fill(0x41);
    const shortB = new Uint8Array(512).fill(0x43);

    globalThis.fetch = vi.fn(async (_input, init) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "accept-ranges": "bytes", "content-length": "2048", etag: '"A"' },
        });
      }
      const range = new Headers(init?.headers).get("range");
      if (range === "bytes=0-1023") {
        return new Response(versionA.slice(0, 1024), {
          status: 206,
          headers: { "content-range": "bytes 0-1023/2048", etag: '"A"' },
        });
      }
      return new Response(shortB, {
        status: 200,
        headers: { "content-length": "512", etag: '"B"' },
      });
    });

    const loaded = await resolveDocumentSourceWithProgressive("https://example.test/doc.pdf", {
      enableProgressiveStreaming: true,
      rangeChunkSize: 1024,
      rangeConcurrency: 1,
    });
    expect(loaded.bytes.byteLength).toBe(512);
    expect(loaded.bytes.every((b) => b === 0x43)).toBe(true);
  });

  it("#637 fetches non-Range URL only once with monotonic progress", async () => {
    const body = new Uint8Array(1536).fill(0x55);
    const calls: string[] = [];
    const ratios: Array<number | null> = [];

    globalThis.fetch = vi.fn(async (_input, init) => {
      calls.push(init?.method ?? "GET");
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "accept-ranges": "none",
            "content-length": String(body.byteLength),
            "content-type": "application/pdf",
          },
        });
      }
      return new Response(body, {
        status: 200,
        headers: {
          "content-length": String(body.byteLength),
          "content-type": "application/pdf",
        },
      });
    });

    const loaded = await resolveDocumentSourceWithProgressive("https://example.test/no-range.pdf", {
      enableProgressiveStreaming: true,
      onProgress: (p) => ratios.push(p.ratio),
    });

    expect(calls).toEqual(["HEAD", "GET"]);
    expect(loaded.bytes.byteLength).toBe(body.byteLength);
    expect(ratios.length).toBeGreaterThan(0);
    for (let i = 1; i < ratios.length; i++) {
      expect((ratios[i] ?? 0) >= (ratios[i - 1] ?? 0)).toBe(true);
    }
  });

  it("#638 rejects oversized HEAD before any GET or progress, and allows exact maxDocumentBytes", async () => {
    const getCalls: string[] = [];
    const progressCalls: number[] = [];

    globalThis.fetch = vi.fn(async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") getCalls.push(method);
      return new Response(null, {
        status: 200,
        headers: {
          "accept-ranges": "bytes",
          "content-length": "2048",
          "content-type": "application/pdf",
        },
      });
    });

    await expect(
      resolveDocumentSourceWithProgressive("https://example.test/huge.pdf", {
        enableProgressiveStreaming: true,
        maxDocumentBytes: 1024,
        onProgress: (p) => progressCalls.push(p.loaded),
      }),
    ).rejects.toThrowError(VellumError);
    expect(getCalls).toHaveLength(0);
    expect(progressCalls).toHaveLength(0);

    // Exact boundary (total === maxDocumentBytes) must succeed
    const exactBody = new Uint8Array(1024).fill(0x25);
    globalThis.fetch = vi.fn(async (_input, init) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "accept-ranges": "bytes",
            "content-length": "1024",
            "content-type": "application/pdf",
            etag: '"A"',
          },
        });
      }
      return new Response(exactBody, {
        status: 206,
        headers: {
          "content-range": "bytes 0-1023/1024",
          "content-type": "application/pdf",
          etag: '"A"',
        },
      });
    });

    const exact = await resolveDocumentSourceWithProgressive("https://example.test/exact.pdf", {
      enableProgressiveStreaming: true,
      maxDocumentBytes: 1024,
      rangeChunkSize: 1024,
    });
    expect(exact.bytes.byteLength).toBe(1024);
  });

  it("#639 preserves Content-Disposition filename and XLSX MIME type under progressive streaming", async () => {
    const body = new Uint8Array(2048).fill(0x01);
    globalThis.fetch = vi.fn(async (_input, init) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "accept-ranges": "bytes",
            "content-length": "2048",
            "content-type": XLSX_MIME,
            "content-disposition": 'attachment; filename="quarterly-report.xlsx"',
            etag: '"A"',
          },
        });
      }
      const range = new Headers(init?.headers).get("range") ?? "";
      const match = /bytes=(\d+)-(\d+)/.exec(range);
      const start = Number(match?.[1] ?? 0);
      const end = Number(match?.[2] ?? 1023);
      return new Response(body.slice(start, end + 1), {
        status: 206,
        headers: {
          "content-range": `bytes ${start}-${end}/2048`,
          "content-type": XLSX_MIME,
          "content-disposition": 'attachment; filename="quarterly-report.xlsx"',
          etag: '"A"',
        },
      });
    });

    const loaded = await resolveDocumentSourceWithProgressive("https://example.test/download", {
      enableProgressiveStreaming: true,
      rangeChunkSize: 1024,
    });
    expect(loaded.fileName).toBe("quarterly-report.xlsx");
    expect(loaded.mimeType).toBe(XLSX_MIME);
  });
});
