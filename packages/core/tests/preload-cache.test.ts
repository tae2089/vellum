import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preloadVellum, resetPreloadVellumCache } from "../src/worker/preload.js";

const files = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"];
const base = "http://localhost/vellum-assets/wasm";

function expected(cached: boolean, prefetchedFiles = files, wasmBaseUrl = base) {
  return { wasmBaseUrl, prefetchedFiles, cached };
}

function pendingFetch() {
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  const fetchImpl = vi.fn<typeof fetch>(() => pending);
  return { fetchImpl, respond };
}

beforeEach(() => {
  resetPreloadVellumCache();
  vi.stubGlobal("location", new URL("http://localhost/"));
});

afterEach(() => {
  resetPreloadVellumCache();
  vi.unstubAllGlobals();
});

describe("preloadVellum cache", () => {
  it("shares pending requests for normalized paths while other bases finish independently", async () => {
    const first = pendingFetch();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response());
    const other = "http://localhost/other/wasm";
    const loading = preloadVellum(first);
    const shared = preloadVellum({ assetsPath: "/demo/../vellum-assets///", fetchImpl });
    const separate = await preloadVellum({ assetsPath: "/other", fetchImpl });
    expect(separate).toEqual(expected(false, files, other));
    expect(await preloadVellum({ assetsPath: "/other/", fetchImpl })).toEqual(
      expected(true, files, other),
    );
    first.respond(new Response());
    expect(await loading).toEqual(expected(false));
    expect(await shared).toEqual(expected(true));
    expect(await preloadVellum({ assetsPath: "/vellum-assets", fetchImpl })).toEqual(
      expected(true),
    );
    expect(first.fetchImpl.mock.calls.map(([url]) => url)).toEqual(
      files.map((f) => `${base}/${f}`),
    );
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(files.map((f) => `${other}/${f}`));
  });

  it("retries all four files after a failed batch and shares the successful retry", async () => {
    const offline = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Offline");
    });
    const failed = preloadVellum({ fetchImpl: offline });
    const sharedFailure = preloadVellum({ fetchImpl: offline });
    expect(await failed).toEqual(expected(false, []));
    expect(await sharedFailure).toEqual(expected(true, []));
    expect(offline).toHaveBeenCalledTimes(4);

    const retry = pendingFetch();
    const loading = preloadVellum(retry);
    const shared = preloadVellum(retry);
    retry.respond(new Response());
    expect(await loading).toEqual(expected(false));
    expect(await shared).toEqual(expected(true));
    expect(await preloadVellum(retry)).toEqual(expected(true));
    expect(retry.fetchImpl.mock.calls.map(([url]) => url)).toEqual(
      files.map((f) => `${base}/${f}`),
    );
  });

  it("shares a batch even when a host fetch callback calls preloadVellum again", async () => {
    const other = vi.fn<typeof fetch>(async () => new Response());
    let shared: ReturnType<typeof preloadVellum> | undefined;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      shared ??= preloadVellum({ fetchImpl: other });
      return new Response();
    });
    expect(await preloadVellum({ fetchImpl })).toEqual(expected(false));
    expect(await shared).toEqual(expected(true));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(other).not.toHaveBeenCalled();
  });

  it("retries a file if its HTTP 200 response body fails after headers arrive", async () => {
    const broken = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error("Transfer interrupted"));
        },
      }),
    );
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      url === `${base}/pdfium.mjs` ? broken : new Response(new Uint8Array([1])),
    );
    expect(await preloadVellum({ fetchImpl })).toEqual(expected(false, files.slice(1)));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const retry = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([2])));
    expect(await preloadVellum({ fetchImpl: retry })).toEqual(expected(false));
    expect(await preloadVellum({ fetchImpl: retry })).toEqual(expected(true));
    expect(retry.mock.calls.map(([url]) => url)).toEqual([`${base}/pdfium.mjs`]);

    resetPreloadVellumCache();
    retry.mockClear();
    expect(await preloadVellum({ fetchImpl: retry })).toEqual(expected(false));
    expect(retry).toHaveBeenCalledTimes(4);
  });

  it("keeps successes in file order and retries only the missing files across batches", async () => {
    const delayed = pendingFetch();
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (url === `${base}/pdfium.mjs`) return delayed.fetchImpl(url);
      if (url === `${base}/pdfium.wasm`) return new Response(null, { status: 503 });
      if (url === `${base}/vellum_core.mjs`) throw new TypeError("Offline");
      return new Response();
    });
    const first = preloadVellum({ fetchImpl });
    await Promise.resolve();
    delayed.respond(new Response());
    const partial = await first;
    expect(partial).toEqual(expected(false, ["pdfium.mjs", "vellum_core.wasm"]));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    partial.prefetchedFiles.length = 0;

    const second = vi.fn<typeof fetch>(async (url) =>
      url === `${base}/pdfium.wasm` ? new Response(null, { status: 404 }) : new Response(),
    );
    const retry = preloadVellum({ fetchImpl: second });
    const shared = preloadVellum({ fetchImpl: second });
    const cumulative = ["pdfium.mjs", "vellum_core.mjs", "vellum_core.wasm"];
    expect(await retry).toEqual(expected(false, cumulative));
    expect(await shared).toEqual(expected(true, cumulative));
    expect(second.mock.calls.map(([url]) => url)).toEqual([
      `${base}/pdfium.wasm`,
      `${base}/vellum_core.mjs`,
    ]);

    const last = vi.fn<typeof fetch>(async () => new Response());
    expect(await preloadVellum({ fetchImpl: last })).toEqual(expected(false));
    expect(await preloadVellum({ fetchImpl: last })).toEqual(expected(true));
    expect(last.mock.calls.map(([url]) => url)).toEqual([`${base}/pdfium.wasm`]);
  });

  it("isolates each caller's file list, including shared and cached results", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response());
    const [first, concurrent] = await Promise.all([
      preloadVellum({ fetchImpl }),
      preloadVellum({ fetchImpl }),
    ]);
    first.prefetchedFiles.splice(0, 1, "other");
    expect(concurrent).toEqual(expected(true));
    concurrent.prefetchedFiles.reverse();
    const cached = await preloadVellum({ fetchImpl });
    expect(cached).toEqual(expected(true));
    cached.prefetchedFiles.length = 0;
    expect(await preloadVellum({ fetchImpl })).toEqual(expected(true));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("ignores a pre-reset success that finishes after a new partial result", async () => {
    const old = pendingFetch();
    const loading = preloadVellum(old);
    await Promise.resolve();
    expect(old.fetchImpl).toHaveBeenCalledTimes(4);
    resetPreloadVellumCache();
    const current = vi.fn<typeof fetch>(async (url) =>
      url === `${base}/vellum_core.wasm` ? new Response(null, { status: 503 }) : new Response(),
    );
    expect(await preloadVellum({ fetchImpl: current })).toEqual(expected(false, files.slice(0, 3)));
    expect(current).toHaveBeenCalledTimes(4);
    old.respond(new Response());
    expect(await loading).toEqual(expected(false));

    const retry = vi.fn<typeof fetch>(async () => new Response());
    expect(await preloadVellum({ fetchImpl: retry })).toEqual(expected(false));
    expect(await preloadVellum({ fetchImpl: retry })).toEqual(expected(true));
    expect(retry.mock.calls.map(([url]) => url)).toEqual([`${base}/vellum_core.wasm`]);
  });

  it("keeps the new in-flight request when an old batch fails after reset", async () => {
    const old = pendingFetch();
    const previous = preloadVellum(old);
    await Promise.resolve();
    resetPreloadVellumCache();
    const current = pendingFetch();
    const loading = preloadVellum(current);
    old.respond(new Response(null, { status: 503 }));
    expect(await previous).toEqual(expected(false, []));
    const shared = preloadVellum(current);
    current.respond(new Response());
    expect(await loading).toEqual(expected(false));
    expect(await shared).toEqual(expected(true));
    expect(await preloadVellum(current)).toEqual(expected(true));
    expect(old.fetchImpl).toHaveBeenCalledTimes(4);
    expect(current.fetchImpl).toHaveBeenCalledTimes(4);
  });
});
