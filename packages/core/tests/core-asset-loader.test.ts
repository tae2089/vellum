import { afterEach, expect, it, vi } from "vitest";
import { loadVellumCoreModule } from "../src/worker/pdfium-loader.js";

afterEach(() => vi.unstubAllGlobals());

it.each(["vellum_core.wasm", "vellum_core.mjs"])(
  "stops initialization when the configured %s is missing or does not match",
  async (name) => {
    const fetchAsset = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockResolvedValueOnce(new Response("fixture"));
    vi.stubGlobal("fetch", fetchAsset);
    const load = () => loadVellumCoreModule("/local", { [name]: "a".repeat(64) });
    await expect(load()).rejects.toMatchObject({
      code: "WASM_LOAD_FAILED",
      message: expect.stringContaining("404"),
    });
    await expect(load()).rejects.toMatchObject({
      code: "WASM_LOAD_FAILED",
      message: expect.stringContaining("Integrity mismatch"),
    });
    expect(fetchAsset.mock.calls).toEqual([[`/local/${name}`], [`/local/${name}`]]);
  },
);
