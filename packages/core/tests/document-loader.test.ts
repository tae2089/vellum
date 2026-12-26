import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveDocumentSource } from "../src/document-loader.js";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, EngineOptions, LoadProgress } from "../src/types.js";

function createStoredZip(entries: Array<{ name: string; content: Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const lfh = new Uint8Array(30 + nameBytes.length + entry.content.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(entry.content, 30 + nameBytes.length);
    localParts.push(lfh);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

describe("document-loader", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses HEAD + HTTP 206 Range chunks when server advertises Accept-Ranges: bytes", async () => {
    const payload = new Uint8Array(25);
    for (let i = 0; i < payload.length; i++) payload[i] = i + 1;

    const seenHeaders: Array<{ method: string; auth: string | null; range: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const headers = new Headers(init?.headers);
        seenHeaders.push({
          method,
          auth: headers.get("Authorization"),
          range: headers.get("Range"),
        });

        if (method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: {
              "Accept-Ranges": "bytes",
              "Content-Length": String(payload.length),
              "Content-Type": "application/pdf",
              etag: '"A"',
            },
          });
        }
        const range = headers.get("Range") ?? "";
        const match = /bytes=(\d+)-(\d+)/.exec(range);
        if (!match) return new Response("bad range", { status: 400 });
        const start = Number(match[1]);
        const end = Number(match[2]);
        const slice = payload.subarray(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end}/${payload.length}`,
            "Content-Type": "application/pdf",
            etag: '"A"',
          },
        });
      }),
    );

    const progress: LoadProgress[] = [];
    const loaded = await resolveDocumentSource("https://example.com/sample.pdf?token=abc", {
      headers: { authorization: "Bearer secret" },
      credentials: "include",
      rangeChunkSize: 10,
      onProgress: (p) => progress.push(p),
    });

    expect(loaded.fileName).toBe("sample.pdf");
    expect(loaded.mimeType).toBe("application/pdf");
    expect(Array.from(loaded.bytes)).toEqual(Array.from(payload));
    expect(seenHeaders.map((h) => h.method)).toEqual(["HEAD", "GET", "GET", "GET"]);
    expect(seenHeaders.every((h) => h.auth === "Bearer secret")).toBe(true);
    expect(seenHeaders.slice(1).map((h) => h.range)).toEqual([
      "bytes=0-9",
      "bytes=10-19",
      "bytes=20-24",
    ]);
    expect(progress.map((p) => p.loaded)).toEqual([10, 20, 25]);
    expect(progress[2]?.ratio).toBe(1);
  });

  it("falls back to standard GET when server does not advertise Accept-Ranges", async () => {
    const payload = new Uint8Array([37, 80, 68, 70, 45]);
    const methods: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        methods.push(init?.method ?? "GET");
        if (init?.method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { "Content-Length": String(payload.length) },
          });
        }
        return new Response(payload, {
          status: 200,
          headers: {
            "Content-Length": String(payload.length),
            "Content-Type": "application/pdf",
          },
        });
      }),
    );

    const loaded = await resolveDocumentSource("https://example.com/fallback.pdf", {
      rangeChunkSize: 2,
    });
    expect(methods).toEqual(["HEAD", "GET"]);
    expect(Array.from(loaded.bytes)).toEqual(Array.from(payload));
  });

  it("throws FETCH_FAILED when HTTP response is not ok", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 404, statusText: "Not Found" })),
    );

    await expect(
      resolveDocumentSource("https://example.com/missing.pdf", { enableRangeStreaming: false }),
    ).rejects.toMatchObject({ code: "FETCH_FAILED" });
  });

  it("forwards per-load password option to DocumentAdapter", async () => {
    let seenOptions: EngineOptions | null = null;
    const adapter: DocumentAdapter = {
      id: "mock",
      canHandle: () => true,
      load: async (_src, opts) => {
        seenOptions = opts;
        return {
          title: "secret.pdf",
          mimeType: "application/pdf",
          pageCount: 1,
          pages: [{ pageIndex: 0, width: 100, height: 100, rotation: 0 }],
          outline: [],
        };
      },
      renderPage: async () => undefined,
      dispose: () => undefined,
    };

    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([1, 2, 3]), { password: "vellum123" });
    expect((seenOptions as EngineOptions | null)?.password).toBe("vellum123");
    expect(engine.getState().loadProgress).toBeNull();
  });

  it("falls back to full GET when 206 Content-Range does not match requested range (#177)", async () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const methods: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        methods.push(method);
        if (method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: {
              "Accept-Ranges": "bytes",
              "Content-Length": "8",
              "Content-Type": "application/pdf",
              etag: '"A"',
            },
          });
        }
        const range = new Headers(init?.headers).get("Range");
        if (range) {
          return new Response(payload.subarray(0, 4), {
            status: 206,
            headers: { "Content-Range": "bytes 0-3/8", etag: '"A"' },
          });
        }
        return new Response(payload, {
          status: 200,
          headers: { "Content-Length": "8", "Content-Type": "application/pdf", etag: '"A"' },
        });
      }),
    );

    const loaded = await resolveDocumentSource("https://example.com/mismatch.pdf", {
      rangeChunkSize: 4,
    });
    expect(methods).toEqual(["HEAD", "GET", "GET", "GET"]);
    expect(Array.from(loaded.bytes)).toEqual(Array.from(payload));
  });

  it("loads DOCX, XLSX, PPTX from Uint8Array, ArrayBuffer, and typeless Blob while rejecting plain ZIP (#214)", async () => {
    const fixturesDir = resolve(process.cwd(), "tests/fixtures");
    const cases: Array<{ file: string; expectedMime: string }> = [
      {
        file: "rich-korean-sample.docx",
        expectedMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {
        file: "korean-sample.xlsx",
        expectedMime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      {
        file: "korean-sample.pptx",
        expectedMime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
    ];

    for (const { file, expectedMime } of cases) {
      const bytes = new Uint8Array(readFileSync(resolve(fixturesDir, file)));
      const engine = new VellumEngine();
      const docFromBytes = await engine.load(bytes);
      expect(docFromBytes.mimeType).toBe(expectedMime);

      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const docFromAb = await engine.load(ab);
      expect(docFromAb.mimeType).toBe(expectedMime);

      const blob = new Blob([bytes]);
      const docFromBlob = await engine.load(blob);
      expect(docFromBlob.mimeType).toBe(expectedMime);
      engine.dispose();
    }

    const plainZip = createStoredZip([
      { name: "hello.txt", content: new TextEncoder().encode("not an office doc") },
    ]);
    const engine = new VellumEngine();
    await expect(engine.load(plainZip)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  });

  it("rejects oversized HEAD Content-Length before allocating Range buffer (#232)", async () => {
    const methods: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        methods.push(init?.method ?? "GET");
        return new Response(null, {
          status: 200,
          headers: {
            "Accept-Ranges": "bytes",
            "Content-Length": String(500 * 1024 * 1024),
            "Content-Type": "application/pdf",
          },
        });
      }),
    );

    await expect(
      resolveDocumentSource("https://example.com/huge.pdf", {
        maxDocumentBytes: 1024,
        rangeChunkSize: 128,
      }),
    ).rejects.toMatchObject({ code: "FETCH_FAILED" });
    expect(methods).toEqual(["HEAD"]);
  });

  it("rejects oversized streaming GET responses when actual bytes exceed limit (#232)", async () => {
    const cancelled = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        let pulled = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            if (pulled <= 4) {
              controller.enqueue(new Uint8Array(600));
            } else {
              controller.close();
            }
          },
          cancel: cancelled,
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        });
      }),
    );

    await expect(
      resolveDocumentSource("https://example.com/stream-bomb.pdf", {
        enableRangeStreaming: false,
        maxDocumentBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "FETCH_FAILED" });
    expect(cancelled).toHaveBeenCalled();
  });

  it("rejects GET responses whose declared Content-Length exceeds limit (#232)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array(10), {
            status: 200,
            headers: { "Content-Length": "4096", "Content-Type": "application/pdf" },
          }),
      ),
    );

    await expect(
      resolveDocumentSource("https://example.com/declared-huge.pdf", {
        enableRangeStreaming: false,
        maxDocumentBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "FETCH_FAILED" });
  });
});
