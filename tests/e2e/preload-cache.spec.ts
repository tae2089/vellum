import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const files = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"];
const firstPath = "/preload-test/a";
const secondPath = "/preload-test/b";
const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");

async function browserPreloader(page: Page) {
  const network: string[] = [];
  await page.route("**/preload-test/**", (route) => {
    network.push(route.request().url());
    return route.abort();
  });
  await page.goto("/");
  const api = await page.evaluateHandle(async (url) => {
    const {
      preloadVellum,
      resetPreloadVellumCache,
    }: typeof import("../../packages/core/src/index.js") = await import(url);
    resetPreloadVellumCache();
    return { preloadVellum, resetPreloadVellumCache };
  }, `/@fs/${core}`);
  const base = (assetsPath: string) =>
    new URL(`${assetsPath.replace(/\/+$/, "")}/wasm`, page.url()).href;

  async function start(assetsPath: string, requested: string[], successes: string[]) {
    const batch = await api.evaluateHandle(
      async (api, { assetsPath, successes }) => {
        const urls: string[] = [];
        const responses: (() => void)[] = [];
        const fetchImpl: typeof fetch = async (input) => {
          const url = input instanceof Request ? input.url : String(input);
          const file = new URL(url).pathname.split("/").pop() ?? "";
          urls.push(url);
          await new Promise<void>((resolve) => responses.push(resolve));
          if (successes.includes(file)) return new Response(new Uint8Array([1, 2, 3]));
          if (file.endsWith(".mjs")) throw new TypeError("Offline");
          if (file !== "pdfium.wasm") return new Response(null, { status: 503 });
          // A 200 response with an interrupted body must be retried, too.
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new TypeError("Incomplete response"));
              },
            }),
          );
        };
        const result = api.preloadVellum({ assetsPath, fetchImpl });
        await Promise.resolve();
        return {
          urls,
          finish() {
            // Successful names must be reported in manifest order, not completion order.
            for (const respond of responses.reverse()) respond();
            return result;
          },
        };
      },
      { assetsPath, successes },
    );
    // Leave the responses outstanding until another caller has had a chance to join.
    await expect
      .poll(() => batch.evaluate(({ urls }) => urls.slice().sort()))
      .toEqual(requested.map((file) => `${base(assetsPath)}/${file}`).sort());
    return async () => {
      const result = await batch.evaluate((batch) => batch.finish());
      await batch.dispose();
      return result;
    };
  }

  return {
    start,
    base,
    reset: () => api.evaluate((api) => api.resetPreloadVellumCache()),
    async close() {
      await api.dispose();
      expect(network).toEqual([]);
    },
  };
}

test("preload retries failures only and shares partial and complete results in manifest order (#1191, #1414)", async ({
  page,
}) => {
  const { start, base, close } = await browserPreloader(page);
  const wasmBaseUrl = base(firstPath);
  const failed = await start(firstPath, files, []);
  const joinedFailure = await start(`${firstPath}/`, [], files);
  expect(await failed()).toEqual({ wasmBaseUrl, cached: false, prefetchedFiles: [] });
  expect(await joinedFailure()).toEqual({ wasmBaseUrl, cached: true, prefetchedFiles: [] });

  const ready = [files[0], files[3]];
  const partial = await start(firstPath, files, ready);
  const shared = await start(`${firstPath}/`, [], files);
  expect(await partial()).toEqual({ wasmBaseUrl, cached: false, prefetchedFiles: ready });
  expect(await shared()).toEqual({ wasmBaseUrl, cached: true, prefetchedFiles: ready });

  const retry = await start(firstPath, [files[1], files[2]], [files[2]]);
  const joinedRetry = await start(firstPath, [], files);
  const recovered = [files[0], files[2], files[3]];
  expect(await retry()).toEqual({ wasmBaseUrl, cached: false, prefetchedFiles: recovered });
  expect(await joinedRetry()).toEqual({ wasmBaseUrl, cached: true, prefetchedFiles: recovered });

  const complete = await start(firstPath, [files[1]], files);
  expect(await complete()).toEqual({ wasmBaseUrl, cached: false, prefetchedFiles: files });
  const reuse = await start(`${firstPath}/`, [], []);
  expect(await reuse()).toEqual({ wasmBaseUrl, cached: true, prefetchedFiles: files });
  await close();
});

test("reset isolates asset paths from late successes and failures in previous batches (#1191, #1414)", async ({
  page,
}) => {
  const { start, base, reset, close } = await browserPreloader(page);
  const a = base(firstPath);
  const b = base(secondPath);
  const oldSuccess = await start(firstPath, files, files);
  const oldFailure = await start(secondPath, files, []);
  await reset();

  const partial = await start(firstPath, files, [files[0]]);
  const complete = await start(secondPath, files, files);
  expect(await partial()).toEqual({ wasmBaseUrl: a, cached: false, prefetchedFiles: [files[0]] });
  expect(await complete()).toEqual({ wasmBaseUrl: b, cached: false, prefetchedFiles: files });
  // Original callers still receive their results, but neither can change the new cache.
  expect(await oldSuccess()).toEqual({ wasmBaseUrl: a, cached: false, prefetchedFiles: files });
  expect(await oldFailure()).toEqual({ wasmBaseUrl: b, cached: false, prefetchedFiles: [] });
  const repair = await start(firstPath, files.slice(1), files);
  const reuse = await start(secondPath, [], []);
  expect(await repair()).toEqual({ wasmBaseUrl: a, cached: false, prefetchedFiles: files });
  expect(await reuse()).toEqual({ wasmBaseUrl: b, cached: true, prefetchedFiles: files });
  await reset();
  const fresh = await start(secondPath, files, files);
  expect(await fresh()).toEqual({ wasmBaseUrl: b, cached: false, prefetchedFiles: files });
  await close();
});
