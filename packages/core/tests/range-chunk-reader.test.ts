import { describe, expect, it, vi } from "vitest";
import { isLinearizedPdfHeader, RangeChunkReader } from "../src/range-chunk-reader.js";

function makeLinearizedBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  const header = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<< /Linearized 1 /L 4096 >>\n");
  bytes.set(header, 0);
  for (let i = header.length; i < size; i++) {
    bytes[i] = i % 251;
  }
  return bytes;
}

function makeRangeServer(data: Uint8Array, supportsRange: boolean) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "content-length": String(data.byteLength),
          ...(supportsRange ? { "accept-ranges": "bytes", etag: '"A"' } : {}),
        },
      });
    }
    const headers = init?.headers as Record<string, string> | undefined;
    const range = headers?.range;
    if (supportsRange && range) {
      const match = /bytes=(\d+)-(\d+)/.exec(range);
      const start = Number(match?.[1] ?? 0);
      const end = Math.min(Number(match?.[2] ?? data.byteLength - 1), data.byteLength - 1);
      return new Response(data.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${data.byteLength}`, etag: '"A"' },
      });
    }
    return new Response(data, {
      status: 200,
      headers: {
        "content-length": String(data.byteLength),
        ...(supportsRange ? { etag: '"A"' } : {}),
      },
    });
  });
}

describe("RangeChunkReader", () => {
  it("detects linearized PDF header marker", () => {
    expect(isLinearizedPdfHeader(makeLinearizedBytes(2048))).toBe(true);
    expect(isLinearizedPdfHeader(new TextEncoder().encode("%PDF-1.7\n<< /Type /Catalog >>"))).toBe(
      false,
    );
  });

  it("stops between cached and missing chunks when a page request is cleared (#1590)", async () => {
    const fetchImpl = makeRangeServer(makeLinearizedBytes(4096), true);
    const reader = new RangeChunkReader({
      url: "https://example.test/sample.pdf",
      chunkSize: 1024,
      fetchImpl,
    });
    await reader.init();
    const pending = reader.readSlice(512, 1024);
    reader.clear();
    await expect(pending).rejects.toMatchObject({ code: "FETCH_FAILED" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(reader.getStats()).toMatchObject({ totalSize: 0, cachedChunks: 0 });
  });

  it("streams sparse chunks via HTTP 206, deduplicates concurrent reads, and bounds LRU cache", async () => {
    const data = makeLinearizedBytes(4096);
    const fetchMock = makeRangeServer(data, true);
    const reader = new RangeChunkReader({
      url: "https://example.test/sample.pdf",
      chunkSize: 1024,
      maxCachedChunks: 2,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const info = await reader.init();
    expect(info).toEqual({ totalSize: 4096, rangeSupported: true, linearized: true });

    // Concurrent reads for the same uncached chunk should issue only 1 range request.
    const [a, b] = await Promise.all([reader.readSlice(2048, 64), reader.readSlice(2060, 64)]);
    expect(a).toEqual(data.slice(2048, 2112));
    expect(b).toEqual(data.slice(2060, 2124));
    expect(reader.getStats().requestCount).toBe(3); // HEAD + chunk 0 + chunk 2

    // Reading chunk 3 should evict oldest chunk (chunk 0) because maxCachedChunks = 2.
    const cross = await reader.readSlice(2900, 300);
    expect(cross).toEqual(data.slice(2900, 3200));
    expect(reader.getStats().cachedChunks).toBe(2);
    expect(reader.getStats().bytesFetched).toBe(3072);
  });

  it("falls back safely to full GET when server does not advertise Range support", async () => {
    const data = makeLinearizedBytes(2048);
    const fetchMock = makeRangeServer(data, false);
    const reader = new RangeChunkReader({
      url: "https://example.test/no-range.pdf",
      chunkSize: 1024,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const info = await reader.init();
    expect(info.rangeSupported).toBe(false);
    expect(info.totalSize).toBe(2048);
    expect(reader.getStats().fallbackLoaded).toBe(true);

    const slice = await reader.readSlice(100, 50);
    expect(slice).toEqual(data.slice(100, 150));
  });

  it("falls back when HEAD advertises bytes but GET responds with 200", async () => {
    const data = makeLinearizedBytes(2048);
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "accept-ranges": "bytes", "content-length": "2048", etag: '"A"' },
        });
      }
      return new Response(data, { status: 200, headers: { etag: '"A"' } });
    });

    const reader = new RangeChunkReader({
      url: "https://example.test/ignores-range.pdf",
      chunkSize: 1024,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const info = await reader.init();
    expect(info.rangeSupported).toBe(false);
    expect(info.linearized).toBe(true);
    expect(reader.getStats().requestCount).toBe(2); // HEAD + single GET (no double download, #239)
    expect(reader.getStats().bytesFetched).toBe(2048);
    expect(await reader.readSlice(0, 16)).toEqual(data.slice(0, 16));
  });
});
