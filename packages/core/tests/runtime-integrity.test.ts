import { afterEach, expect, it, vi } from "vitest";
import { HwpRuntime } from "../src/worker/hwp-runtime.js";
import { loadPdfiumModule, loadVellumCoreModule } from "../src/worker/pdfium-loader.js";
import { RuntimeInit } from "../src/worker/runtime-assets.js";

afterEach(() => vi.unstubAllGlobals());

it("shares only one initialization with the same runtime configuration", async () => {
  const init = new RuntimeInit();
  const load = vi.fn(async () => "ready");
  const first = { "pdfium.mjs": "a".repeat(64), "pdfium.wasm": "b".repeat(64) };
  const current = init.start("/assets", first, load);
  expect(init.start("/assets", Object.fromEntries(Object.entries(first).reverse()), load)).toBe(
    current,
  );
  await expect(current).resolves.toBe("ready");
  await expect(init.start("/other", first, load)).rejects.toMatchObject({
    code: "WASM_LOAD_FAILED",
  });
  await expect(init.start("/assets", undefined, load)).rejects.toMatchObject({
    code: "WASM_LOAD_FAILED",
  });
  expect(load).toHaveBeenCalledOnce();
});

it("allows another initialization after an HTTP failure", async () => {
  const init = new RuntimeInit();
  await expect(
    init.start("/assets", {}, async () => {
      throw new TypeError("unavailable");
    }),
  ).rejects.toMatchObject({ code: "WASM_LOAD_FAILED" });
  await expect(init.start("/assets", {}, async () => "ready")).resolves.toBe("ready");
});

it.each([
  "pdfium.wasm",
  "pdfium.mjs",
  "pdfium.js",
  "vellum_core.wasm",
  "vellum_core.mjs",
  "rhwp.js",
  "rhwp_bg.wasm",
])("requires a readable asset and valid digest for %s", async (name) => {
  const fetchAsset = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(new Response("example"));
  vi.stubGlobal("fetch", fetchAsset);
  const load = name.startsWith("pdfium")
    ? loadPdfiumModule
    : name.startsWith("vellum")
      ? loadVellumCoreModule
      : (base: string, digests: Record<string, string>) => new HwpRuntime().init(base, digests);
  await expect(load("/assets", { [name]: "c".repeat(64) })).rejects.toMatchObject({
    code: "WASM_LOAD_FAILED",
  });
  await expect(load("/assets", { [name]: "" })).rejects.toMatchObject({ code: "WASM_LOAD_FAILED" });
  const file = name === "pdfium.js" ? "pdfium.mjs" : name;
  expect(fetchAsset.mock.calls).toEqual([[`/assets/${file}`], [`/assets/${file}`]]);
});
