import { describe, expect, it, vi } from "vitest";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { parseFontManifest } from "../src/fonts/font-manifest.js";
import {
  mountCustomFontsInPdfium,
  preloadCustomFontManifest,
  resolveKoreanFontManifestEntries,
} from "../src/worker/pdfium-fonts.js";
import { preloadVellum, resetPreloadVellumCache } from "../src/worker/preload.js";

describe("Phase 40: Non-COOP/COEP default, Korean font fallback & preloadVellum", () => {
  it("does not throw COOP_COEP_MISSING by default when crossOriginIsolated is false", async () => {
    const prevSelf = globalThis.self;
    globalThis.self = { crossOriginIsolated: false } as unknown as typeof globalThis.self;
    try {
      const pdf = new PdfWasmDocumentAdapter();
      await expect(
        pdf.load(
          {
            bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
            fileName: "non-coop.pdf",
            mimeType: "application/pdf",
          },
          { assetsPath: "/vellum-assets" },
        ),
      ).rejects.not.toMatchObject({ code: "COOP_COEP_MISSING" });
    } finally {
      globalThis.self = prevSelf;
    }
  });

  it("prefetches the PDF Worker's exact module and WASM URLs once per normalized base", async () => {
    resetPreloadVellumCache();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1, 2, 3])));
    const base = "http://localhost/vellum-assets/wasm";
    const files = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"];
    const [first, concurrent] = await Promise.all([
      preloadVellum({ fetchImpl }),
      preloadVellum({ assetsPath: "/vellum-assets/", fetchImpl }),
    ]);
    const later = await preloadVellum({ assetsPath: "/vellum-assets", fetchImpl });
    expect(first).toEqual({ wasmBaseUrl: base, cached: false, prefetchedFiles: files });
    expect(concurrent).toEqual({ ...first, cached: true });
    expect(later).toEqual(concurrent);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(
      files.map((file) => `${base}/${file}`),
    );
  });

  it("reports only successful preloads when an asset is missing or offline", async () => {
    resetPreloadVellumCache();
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/pdfium.wasm")) throw new TypeError("Offline");
      if (String(url).endsWith("/vellum_core.mjs")) return new Response(null, { status: 404 });
      return new Response();
    });
    const result = await preloadVellum({ assetsPath: "/custom", fetchImpl });
    expect(result).toEqual({
      wasmBaseUrl: "http://localhost/custom/wasm",
      prefetchedFiles: ["pdfium.mjs", "vellum_core.wasm"],
      cached: false,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("matches Korean font manifest entries and mounts into Emscripten FS + PDFium", async () => {
    const manifest = parseFontManifest({
      fallback: "NotoSansKR",
      fontList: [
        { id: "NotoSansKR", family: "NotoSansKR", file: "NotoSansKR-Regular.otf" },
        { id: "OtherFont", family: "Inter", file: "Inter.woff2" },
      ],
      matchPatterns: [],
    });
    const matched = resolveKoreanFontManifestEntries(manifest);
    expect(matched.map((e) => e.id)).toEqual(["NotoSansKR"]);

    const written = new Map<string, Uint8Array>();
    const addFontSpy = vi.fn();
    const mountRes = mountCustomFontsInPdfium(
      {
        // biome-ignore lint/style/useNamingConvention: Emscripten heap symbol
        HEAPU8: new Uint8Array(4096),
        _malloc: () => 64,
        _free: () => {},
        // biome-ignore lint/style/useNamingConvention: Emscripten virtual filesystem API
        FS: {
          mkdir: () => {},
          writeFile: (path, data) => {
            written.set(path, data);
          },
        },
        // biome-ignore lint/style/useNamingConvention: PDFium C ABI export
        _FPDF_AddInstalledFont: addFontSpy,
      },
      [
        {
          id: "NotoSansKR",
          family: "NotoSansKR",
          fileName: "NotoSansKR-Regular.otf",
          bytes: new Uint8Array([0x4f, 0x54, 0x54, 0x4f]),
        },
      ],
      512,
    );
    expect(mountRes.mountedPaths).toEqual(["/vellum-fonts/NotoSansKR-Regular.otf"]);
    expect(mountRes.registeredCount).toBe(1);
    expect(addFontSpy).toHaveBeenCalledTimes(1);
    expect(addFontSpy).toHaveBeenCalledWith(512, 64, 129);
    expect(written.has("/vellum-fonts/NotoSansKR-Regular.otf")).toBe(true);

    const fetched = await preloadCustomFontManifest("https://fonts.example.test", async (url) => {
      if (String(url).endsWith("fonts.json")) {
        return new Response(
          JSON.stringify({
            fallback: "NotoSansKR",
            fontList: [{ id: "NotoSansKR", family: "NotoSansKR", file: "NotoSansKR.otf" }],
          }),
          { status: 200 },
        );
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    });
    expect(fetched).toHaveLength(1);
    expect(fetched[0]?.family).toBe("NotoSansKR");
  });
});
