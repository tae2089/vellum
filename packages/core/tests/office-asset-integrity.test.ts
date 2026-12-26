import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import type { OfficeWorkerRequest, OfficeWorkerResponse } from "../src/worker/office-worker.js";
import { parseDocxOffThread } from "../src/worker/office-worker-client.js";

const fixture = buildStoredZip([
  {
    name: "word/document.xml",
    data: new TextEncoder().encode("<w:document><w:body><w:p/></w:body></w:document>"),
  },
]);
const content = "Synthetic Office asset";
const digest = createHash("sha256").update(content).digest("hex");
const base = "https://viewer.invalid/vellum-assets/wasm";
const failure = { name: "VellumError", code: "WASM_LOAD_FAILED" };

beforeEach(() => {
  vi.stubGlobal("location", new URL("https://viewer.invalid/demo/"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(["WebKit", "no Worker"])("Office asset checks on %s (#1159)", (runtime) => {
  beforeEach(() => {
    if (runtime === "WebKit") {
      vi.stubGlobal("navigator", { userAgent: "AppleWebKit/605.1.15" });
      vi.stubGlobal("Worker", class {});
    } else vi.stubGlobal("Worker", undefined);
  });

  it("respects an explicit origin-root assetsPath", async () => {
    const fetchAsset = vi.fn(async () => new Response(content));
    vi.stubGlobal("fetch", fetchAsset);
    await parseDocxOffThread(fixture, "root.docx", {
      assetsPath: "",
      assetIntegrity: { "vellum_core.wasm": digest },
    });
    expect(fetchAsset).toHaveBeenCalledWith("https://viewer.invalid/wasm/vellum_core.wasm");
  });

  it("checks both assets before JS parsing and keeps an input snapshot", async () => {
    const fetchAsset = vi.fn(async () => new Response(content));
    vi.stubGlobal("fetch", fetchAsset);
    const compile = vi.spyOn(WebAssembly, "compile");
    const input = fixture.slice();
    const assetIntegrity = { "vellum_core.wasm": digest, "vellum_core.mjs": digest };
    const open = parseDocxOffThread(input, "fixture.docx", { assetIntegrity });
    input.fill(0);
    assetIntegrity["vellum_core.mjs"] = "";
    await expect(open).resolves.toMatchObject({ title: "fixture.docx" });
    expect(fetchAsset.mock.calls).toEqual([
      [`${base}/vellum_core.wasm`],
      [`${base}/vellum_core.mjs`],
    ]);
    expect(compile).not.toHaveBeenCalled();
  });

  it.each([
    ["vellum_core.mjs", ""],
    ["vellum_core.wasm", "0".repeat(64)],
  ])("rejects an invalid %s digest", async (name, hash) => {
    vi.stubGlobal("fetch", async () => new Response(content));
    await expect(
      parseDocxOffThread(fixture, "fixture.docx", { assetIntegrity: { [name]: hash } }),
    ).rejects.toMatchObject(failure);
  });

  it("reports HTTP and network failures and leaves unconfigured parsing unchanged", async () => {
    const fetchAsset = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new TypeError("Offline"));
    vi.stubGlobal("fetch", fetchAsset);
    const options = { assetsPath: "/office", assetIntegrity: { "vellum_core.mjs": digest } };
    await expect(parseDocxOffThread(fixture, "file.docx", options)).rejects.toMatchObject(failure);
    await expect(parseDocxOffThread(fixture, "file.docx", options)).rejects.toMatchObject(failure);
    await expect(parseDocxOffThread(fixture, "file.docx")).resolves.toMatchObject({
      title: "file.docx",
    });
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    expect(fetchAsset).toHaveBeenCalledWith("https://viewer.invalid/office/wasm/vellum_core.mjs");
  });
});

it("reports a failed required Office initialization instead of optional fallback (#1159)", async () => {
  const postMessage = vi.fn<(message: OfficeWorkerResponse) => void>();
  const scope = {
    postMessage,
    onmessage: undefined as undefined | ((event: { data: OfficeWorkerRequest }) => Promise<void>),
  };
  vi.stubGlobal("self", scope);
  vi.stubGlobal("fetch", async () => new Response(content));
  await import("../src/worker/office-worker.js");
  expect(postMessage).toHaveBeenCalledWith({ kind: "ready" });
  for (const name of ["vellum_core.mjs", "vellum_core.wasm"]) {
    await scope.onmessage?.({
      data: { id: 1, kind: "init-wasm", wasmBaseUrl: base, assetIntegrity: { [name]: "" } },
    });
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 1, ok: false, code: "WASM_LOAD_FAILED" }),
    );
  }
});
