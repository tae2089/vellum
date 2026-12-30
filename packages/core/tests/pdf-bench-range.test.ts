import { afterEach, describe, expect, it } from "vitest";
import {
  buildTextPdf,
  reportRangeTiming,
  startRangeServer,
} from "../../../scripts/perf-bench-fixtures.mjs";
import { resolveDocumentSource } from "../src/document-loader.js";

const fixture = buildTextPdf(2);
let activeServer: Awaited<ReturnType<typeof startRangeServer>>["server"] | undefined;

async function start(advertiseVersion = true) {
  const result = await startRangeServer(fixture, { advertiseVersion });
  activeServer = result.server;
  return result;
}

afterEach(async () => {
  if (!activeServer) return;
  const server = activeServer;
  activeServer = undefined;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe("PDF benchmark range fixture", () => {
  it("advertises a CORS-readable strong validator and enables real SDK range downloads", async () => {
    const { url, takeTraffic } = await start();
    const head = await fetch(url, { method: "HEAD" });
    const etag = head.headers.get("etag");
    expect(etag).toMatch(/^"[^"]+"$/);
    const options = await fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "GET",
        "access-control-request-headers": "if-range, range",
      },
    });
    expect(options.status).toBe(204);
    expect(options.headers.get("access-control-allow-headers")?.toLowerCase()).toBe(
      "range, if-range",
    );
    expect(head.headers.get("access-control-expose-headers")?.toLowerCase()).toBe(
      "accept-ranges, content-range, etag",
    );

    const loaded = await resolveDocumentSource(url, { rangeChunkSize: 512 });
    expect(loaded.bytes).toEqual(new Uint8Array(fixture));
    const report = reportRangeTiming(12, takeTraffic());
    expect(report).toMatchObject({ rangeTtfpMs: 12, urlTtfpMs: 12, urlLoadMode: "range" });
    expect(report.requests.length).toBeGreaterThan(1);
    for (const request of report.requests) {
      expect(request).toMatchObject({ status: 206, ifRange: etag, versionMatched: true });
      expect(request.range).toMatch(/^bytes=\d+-\d+$/);
    }
  });

  it("reports the unversioned SDK fallback as a full download", async () => {
    const { url, takeTraffic } = await start(false);
    const loaded = await resolveDocumentSource(url, { rangeChunkSize: 512 });
    expect(loaded.bytes).toEqual(new Uint8Array(fixture));
    expect(reportRangeTiming(12, takeTraffic())).toMatchObject({
      rangeTtfpMs: null,
      urlTtfpMs: 12,
      urlLoadMode: "full-download",
      requests: [{ range: null, status: 200 }],
    });
  });

  it("keeps a full fallback out of the range metric even after a valid partial response", async () => {
    const { url, takeTraffic } = await start();
    const head = await fetch(url, { method: "HEAD" });
    const etag = head.headers.get("etag") ?? "";
    const partial = await fetch(url, { headers: { range: "bytes=0-7", "if-range": etag } });
    await partial.arrayBuffer();
    expect(partial.status).toBe(206);
    const full = await fetch(url, { headers: { range: "bytes=0-7", "if-range": '"stale"' } });
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(new Uint8Array(fixture));
    expect(reportRangeTiming(12, takeTraffic())).toMatchObject({
      rangeTtfpMs: null,
      urlLoadMode: "full-download",
      requests: [{ status: 206 }, { status: 200 }],
    });
  });
  it("applies the validator before interpreting suffix and unsatisfiable ranges", async () => {
    const { url, takeTraffic } = await start();
    const head = await fetch(url, { method: "HEAD" });
    const etag = head.headers.get("etag") ?? "";
    const suffix = await fetch(url, { headers: { range: "bytes=-8", "if-range": etag } });
    expect(suffix.status).toBe(206);
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(
      new Uint8Array(fixture.subarray(-8)),
    );
    const range = `bytes=${fixture.length}-`;
    const validVersion = await fetch(url, { headers: { range, "if-range": etag } });
    expect(validVersion.status).toBe(416);
    const stale = await fetch(url, { headers: { range, "if-range": '"stale"' } });
    expect(stale.status).toBe(200);
    expect(new Uint8Array(await stale.arrayBuffer())).toEqual(new Uint8Array(fixture));
    expect(reportRangeTiming(12, takeTraffic())).toMatchObject({
      rangeTtfpMs: null,
      urlLoadMode: "full-download",
      requests: [{ status: 206 }, { status: 416 }, { status: 200 }],
    });
  });
});
