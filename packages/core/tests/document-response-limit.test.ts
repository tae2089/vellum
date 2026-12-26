import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_DOCUMENT_BYTES, resolveDocumentSource } from "../src/document-loader.js";
import { resolveDocumentSourceWithProgressive } from "../src/engine-progressive.js";
import { VellumError } from "../src/errors.js";
import { ProgressivePdfLoader } from "../src/progressive-pdf-loader.js";
import { RangeChunkReader } from "../src/range-chunk-reader.js";
import { PdfWorkerGuard } from "../src/worker/pdf-worker-guard.js";

afterEach(() => vi.unstubAllGlobals());
const url = "https://example.test/sample.pdf";
const chunkSize = 1024;
const maxDocumentBytes = 2048;
const strong = { etag: '"A"' };

function head(total = 2048) {
  return new Response(null, {
    headers: { ...strong, "content-length": String(total), "accept-ranges": "bytes" },
  });
}
function stream(status: number, declared?: number) {
  const headers = new Headers(strong);
  if (declared !== undefined) headers.set("content-length", String(declared));
  if (status === 206) headers.set("content-range", "bytes 0-1023/2048");
  const cancel = vi.fn(async () => {
    throw new Error("late cancellation failure");
  });
  const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
    controller.enqueue(new Uint8Array(512));
    if (pull.mock.calls.length === 9) controller.close();
  });
  const response = new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
    headers,
    status,
  });
  return { response, cancel, pull };
}
const loaders = ["range", "progressive", "engine", "download"] as const;
async function download(loader: (typeof loaders)[number], fetchImpl: typeof fetch, max?: number) {
  const options = { url, fetchImpl, chunkSize, maxDocumentBytes: max };
  if (loader === "range") return new RangeChunkReader(options).init();
  if (loader === "progressive") return new ProgressivePdfLoader(options).init();
  vi.stubGlobal("fetch", fetchImpl);
  const opts = { maxDocumentBytes: max, rangeConcurrency: 1, rangeChunkSize: chunkSize };
  if (loader === "engine")
    return resolveDocumentSourceWithProgressive(url, { ...opts, enableProgressiveStreaming: true });
  return resolveDocumentSource(url, opts);
}
describe.each(loaders)("document receive limits for %s (#1322)", (loader) => {
  it.each([undefined, Number.NaN, -1, 0])(
    "rejects an oversized HEAD without a GET (limit %s)",
    async (max) => {
      const fetchImpl = vi.fn(async () => head(DEFAULT_MAX_DOCUMENT_BYTES + 1));
      await expect(download(loader, fetchImpl, max)).rejects.toMatchObject({
        code: "FETCH_FAILED",
        details: {
          sizeBytes: DEFAULT_MAX_DOCUMENT_BYTES + 1,
          maxDocumentBytes: DEFAULT_MAX_DOCUMENT_BYTES,
        },
      });
      expect(fetchImpl).toHaveBeenCalledOnce();
    },
  );
  it.each([
    { status: 200, declared: undefined, pulls: 5 },
    { status: 200, declared: 512, pulls: 5 },
    { status: 200, declared: 2049, pulls: 0 },
    { status: 206, declared: undefined, pulls: 3 },
    { status: 206, declared: 1024, pulls: 3 },
    { status: 206, declared: 1025, pulls: 0 },
  ])("stops HTTP $status immediately (declared $declared)", async ({ status, declared, pulls }) => {
    const { response, pull, cancel } = stream(status, declared);
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "HEAD") return status === 206 ? head() : new Response(null);
      return response;
    });
    const details = status === 206 ? { maxRangeBytes: chunkSize } : { maxDocumentBytes };
    await expect(download(loader, fetchImpl, maxDocumentBytes)).rejects.toMatchObject({
      code: "FETCH_FAILED",
      details: { ...details, sizeBytes: pulls ? pulls * 512 : declared },
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(pull).toHaveBeenCalledTimes(pulls);
    expect(response.body?.locked).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
it("stops a 200 after an accepted 206 without publishing the replacement or losing cached data", async () => {
  const { response, pull, cancel } = stream(200);
  const first = new Uint8Array(chunkSize).fill(75);
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(head())
    .mockResolvedValueOnce(
      new Response(first.slice(), {
        status: 206,
        headers: { ...strong, "content-range": "bytes 0-1023/2048" },
      }),
    )
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(new Response(new Uint8Array(maxDocumentBytes), { headers: strong }));
  const loader = new ProgressivePdfLoader({ url, chunkSize, fetchImpl, maxDocumentBytes });
  await loader.init();
  await expect(loader.materializeAll(1)).rejects.toMatchObject({
    code: "FETCH_FAILED",
    details: { maxDocumentBytes },
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(pull).toHaveBeenCalledTimes(5);
  expect(loader.getFullFallbackBytes()).toBeNull();
  expect(loader.readCachedSlice(0, chunkSize)).toEqual(first);
  await expect(loader.materializeAll(1)).resolves.toHaveLength(maxDocumentBytes);
});
it("only forwards numeric size counters across the Worker boundary", () => {
  const send = vi.fn();
  const guard = new PdfWorkerGuard(send);
  guard.reportError(
    3,
    new VellumError("FETCH_FAILED", "size", {
      details: { sizeBytes: 2050, maxDocumentBytes, url },
    }),
  );
  expect(send.mock.calls[0]?.[0]).toEqual({
    id: 3,
    ok: false,
    code: "FETCH_FAILED",
    message: "size",
    details: { sizeBytes: 2050, maxDocumentBytes },
  });
  guard.reportError(4, new VellumError("FETCH_FAILED", "other", { details: { url } }));
  expect(send.mock.calls[1]?.[0]).not.toHaveProperty("details");
});
