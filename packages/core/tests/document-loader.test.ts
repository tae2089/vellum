import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveDocumentSource } from "../src/document-loader.js";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, EngineOptions, LoadProgress } from "../src/types.js";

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
});
