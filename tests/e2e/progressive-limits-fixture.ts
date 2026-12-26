import path from "node:path";
import type { Page } from "@playwright/test";

export const coreApi = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
export type LimitScenario = "default" | "no-size" | "understated" | "oversized-range";

export async function routeLimitedPdf(page: Page, scenario: LimitScenario, pdf: Buffer) {
  const url = new URL(`/limit-${scenario}.pdf`, page.url()).href;
  const chunkSize = 1024;
  const maxDocumentBytes = scenario === "default" ? undefined : pdf.length;
  const requests: { method: string; range: string | null; status: number }[] = [];
  // Exercise the default 100 MiB cap with a declared length only.
  let declaredSize = scenario === "default" ? 100 * 1024 * 1024 + 1 : pdf.length;
  if (scenario === "no-size") declaredSize = 0;
  let recovered = false;
  await page.route(url, async (route) => {
    const request = route.request();
    const method = request.method();
    const range = request.headers().range ?? null;
    const match = range?.match(/^bytes=(\d+)-(\d+)$/);
    const headers: Record<string, string> = {
      "accept-ranges": "bytes",
      "content-type": "application/pdf",
      etag: recovered ? '"complete"' : '"partial"',
    };
    if (method === "HEAD") {
      if (declaredSize) headers["content-length"] = String(declaredSize);
      requests.push({ method, range, status: 200 });
      return route.fulfill({ headers });
    }
    if (match && (recovered || scenario === "oversized-range")) {
      const start = Number(match[1]);
      const end = Math.min(Number(match[2]), pdf.length - 1);
      headers["content-range"] = `bytes ${start}-${end}/${pdf.length}`;
      // The rejected response contains a second chunk beyond the requested end.
      const body = pdf.subarray(start, end + 1 + (recovered ? 0 : chunkSize));
      requests.push({ method, range, status: 206 });
      return route.fulfill({ status: 206, headers, body });
    }
    const body = recovered ? pdf : Buffer.concat([pdf, Buffer.alloc(2 * chunkSize, 32)]);
    requests.push({ method, range, status: 200 });
    return route.fulfill({ headers, body });
  });

  return {
    scenario,
    url,
    chunkSize,
    maxDocumentBytes,
    requests,
    recover() {
      declaredSize = pdf.length;
      recovered = true;
    },
  };
}

export async function probeProgressiveLimit(
  page: Page,
  source: Awaited<ReturnType<typeof routeLimitedPdf>>,
) {
  const { scenario, url, chunkSize, maxDocumentBytes } = source;
  return page.evaluate(
    async ({ api, scenario, url, chunkSize, maxDocumentBytes }) => {
      const {
        ProgressivePdfLoader,
        VellumError,
      }: typeof import("../../packages/core/src/index.js") = await import(api);
      const stream = { pulls: 0, receivedBytes: 0, cancelled: false };
      const fetchImpl: typeof fetch = async (input, init) => {
        const response = await fetch(input, init);
        if (init?.method === "HEAD" || !response.body) return response;
        // Playwright sets Content-Length when fulfilling a route with bytes. Adjust
        // only the browser-visible header and meter the response without prefetching.
        const headers = new Headers(response.headers);
        if (scenario === "understated") headers.set("content-length", String(maxDocumentBytes));
        else headers.delete("content-length");
        const reader = response.body.getReader();
        let pending: Uint8Array | undefined;
        const body = new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              if (!pending?.length) {
                const next = await reader.read();
                if (next.done) {
                  controller.close();
                  return;
                }
                pending = next.value;
              }
              const chunk = pending.slice(0, 512);
              pending = pending.subarray(chunk.length);
              stream.pulls++;
              stream.receivedBytes += chunk.length;
              controller.enqueue(chunk);
            },
            cancel() {
              stream.cancelled = true;
              return reader.cancel();
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(body, { status: response.status, headers });
      };
      let firstChunkReady = false;
      const loader = new ProgressivePdfLoader({
        url,
        chunkSize,
        maxDocumentBytes,
        fetchImpl,
        onFirstChunkReady() {
          firstChunkReady = true;
        },
      });
      try {
        await loader.init();
        throw new Error("Expected the progressive load to stop before displaying the document");
      } catch (error) {
        if (!(error instanceof VellumError)) throw error;
        return {
          ...stream,
          code: error.code,
          details: error.details,
          firstChunkReady,
          cachedBytes: loader.getState().loadedBytes,
          hasFullDocument: loader.getFullFallbackBytes() !== null,
        };
      } finally {
        loader.clear();
      }
    },
    { api: coreApi, scenario, url, chunkSize, maxDocumentBytes },
  );
}
