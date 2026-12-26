import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { VellumEngine } from "../src/engine.js";
import type { EngineOptions } from "../src/types.js";
import * as policy from "../src/url-policy.js";
import { preloadVellum, resetPreloadVellumCache } from "../src/worker/preload.js";

const viewerOrigin = "https://viewer.invalid";
const assetOrigin = "https://assets.invalid";
const officeFiles = {
  docx: "word/document.xml",
  xlsx: "xl/workbook.xml",
  pptx: "ppt/presentation.xml",
};
const routes = ["pdf", "progressive-pdf", "hwp", "docx", "xlsx", "pptx", "preload"] as const;
type Route = (typeof routes)[number];

interface Request {
  id: number;
  type?: string;
  kind?: string;
  wasmBaseUrl?: string;
}

const posted = vi.fn<(request: Request) => void>();
const fetchAsset = vi.fn<typeof fetch>(async () => new Response());

// Keep the real adapter selection and Worker clients. Only the transport is simulated.
class AssetWorker {
  onmessage?: (event: { data: unknown }) => void;

  constructor(url: URL) {
    if (url.pathname.includes("office-worker")) {
      queueMicrotask(() => this.onmessage?.({ data: { kind: "ready" } }));
    }
  }

  postMessage(request: Request): void {
    posted(request);
    const { id, type, kind } = request;
    const document = { title: "fixture", pageCount: 0, pages: [], outline: [] };
    const result = {
      "docx-layout": { ...document, parsed: { title: document.title, comments: [] } },
      xlsx: { title: document.title, sheets: [] },
      pptx: { title: document.title, slides: [] },
    };
    const data = { id, ok: true, type, kind, document, loaded: true, engineVersion: "fixture" };
    if (kind === "docx-layout" || kind === "xlsx" || kind === "pptx") {
      this.onmessage?.({ data: { ...data, result: result[kind] } });
    } else {
      this.onmessage?.({ data });
    }
  }

  terminate(): void {}
}

function fixture(format: Exclude<Route, "preload" | "progressive-pdf">) {
  if (format === "pdf") return new TextEncoder().encode("%PDF-1.7");
  if (format === "hwp") return new Blob(["fixture"], { type: "application/x-hwp" });
  return buildStoredZip([{ name: officeFiles[format], data: new TextEncoder().encode("<root/>") }]);
}

async function load(route: Route, options: EngineOptions) {
  if (route === "preload") return preloadVellum(options);
  const engine = new VellumEngine(options);
  try {
    if (route === "progressive-pdf") {
      return await engine.load(`${viewerOrigin}/fixture.pdf`, { enableProgressiveStreaming: true });
    }
    return await engine.load(fixture(route));
  } finally {
    engine.dispose();
  }
}

beforeEach(() => {
  vi.stubGlobal("location", new URL(`${viewerOrigin}/demo/`));
  vi.stubGlobal("Worker", AssetWorker);
  vi.stubGlobal("fetch", fetchAsset);
  vi.spyOn(policy, "resolveSafeWasmBaseUrl");
});

afterEach(() => {
  resetPreloadVellumCache();
  posted.mockClear();
  fetchAsset.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function expectBlocked(route: Route, allowedAssetOrigins?: string[]) {
  const assetsPath = `${assetOrigin}/runtime/`;
  await expect(load(route, { assetsPath, allowedAssetOrigins })).rejects.toMatchObject({
    name: "VellumError",
    code: "WASM_LOAD_FAILED",
    details: { origin: assetOrigin },
  });
  expect(policy.resolveSafeWasmBaseUrl).toHaveBeenCalledWith(assetsPath, allowedAssetOrigins);
  expect(posted).not.toHaveBeenCalled();
  expect(fetchAsset).not.toHaveBeenCalled();
}

describe.each(routes)("%s asset origin policy (#1182)", (route) => {
  it("rejects a cross-origin URL by default before sending any requests", () =>
    expectBlocked(route));
  it("rejects an origin missing from a configured allowlist", () =>
    expectBlocked(route, ["https://other.invalid"]));

  it.each([
    { path: "./assets", base: `${viewerOrigin}/demo/assets`, allowedAssetOrigins: undefined },
    { path: assetOrigin, base: assetOrigin, allowedAssetOrigins: [assetOrigin] },
  ])("uses the shared resolved URL for $path", async ({ path, base, allowedAssetOrigins }) => {
    const assetsPath = `${path}/${route}/`;
    const wasmBaseUrl = `${base}/${route}/wasm`;
    await load(route, { assetsPath, allowedAssetOrigins });
    expect(policy.resolveSafeWasmBaseUrl).toHaveBeenCalledWith(assetsPath, allowedAssetOrigins);
    expect(policy.resolveSafeWasmBaseUrl).toHaveReturnedWith(wasmBaseUrl);
    if (route === "preload") {
      expect(posted).not.toHaveBeenCalled();
      expect(fetchAsset).toHaveBeenCalled();
      for (const [url] of fetchAsset.mock.calls) {
        expect(String(url).startsWith(`${wasmBaseUrl}/`)).toBe(true);
      }
    } else {
      const init = route in officeFiles ? { kind: "init-wasm" } : { type: "init" };
      expect(posted.mock.calls[0]?.[0]).toMatchObject({ ...init, wasmBaseUrl });
      expect(fetchAsset).not.toHaveBeenCalled();
    }
  });
});

it.each(["docx", "xlsx", "pptx"] as const)(
  "checks %s assets before falling back to parsing without a Worker",
  async (format) => {
    vi.stubGlobal("Worker", undefined);
    await expectBlocked(format);
  },
);

it("keeps concurrent Office parses on their original asset settings", async () => {
  const { parseXlsxOffThread } = await import("../src/worker/office-worker-client.js");
  const workers: DeferredWorker[] = [];
  class DeferredWorker extends AssetWorker {
    requests: Request[] = [];
    terminate = vi.fn();
    constructor(url: URL) {
      super(url);
      workers.push(this);
    }
    postMessage(request: Request) {
      this.requests.push(request);
    }
    complete(title: string) {
      for (const { id, kind } of this.requests.splice(0)) {
        this.onmessage?.({ data: { id, kind, ok: true, loaded: true, result: { title } } });
      }
    }
  }
  vi.stubGlobal("Worker", DeferredWorker);
  const open = (digest?: string) =>
    parseXlsxOffThread(new Uint8Array(), "fixture.xlsx", {
      assetsPath: "/concurrent",
      assetIntegrity: digest ? { "vellum_core.wasm": digest } : undefined,
    });
  const first = open();
  const pinned = open("a".repeat(64));
  const duplicate = open("a".repeat(64));
  await Promise.resolve();
  expect(workers).toHaveLength(2);
  const [old, current] = workers;
  expect(current.requests.map(({ kind }) => kind)).toEqual(["init-wasm"]);
  expect(current.requests[0]).toMatchObject({
    assetIntegrity: { "vellum_core.wasm": "a".repeat(64) },
  });
  current.complete("verified");
  expect(current.requests.map(({ kind }) => kind)).toEqual(["xlsx"]);
  current.complete("second");
  await expect(pinned).resolves.toEqual({ title: "second" });
  expect(current.requests.map(({ kind }) => kind)).toEqual(["xlsx"]);
  current.complete("third");
  await expect(duplicate).resolves.toEqual({ title: "third" });
  expect(old.terminate).not.toHaveBeenCalled();
  old.complete("first");
  await expect(first).resolves.toEqual({ title: "first" });
  expect(old.terminate).toHaveBeenCalledTimes(1);
  expect(current.terminate).not.toHaveBeenCalled();
  const changed = open("b".repeat(64));
  expect(current.terminate).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  workers[2].complete("verified");
  workers[2].complete("changed");
  await expect(changed).resolves.toEqual({ title: "changed" });
});
