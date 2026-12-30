import { describe, expect, it, vi } from "vitest";
import {
  loadPdfiumFonts,
  MAX_CUSTOM_FONT_BYTES,
  mountCustomFontsInPdfium,
  preloadCustomFontManifest,
} from "../src/worker/pdfium-fonts.js";

const base = "https://fonts.example.test/assets";
const bytes = new Uint8Array([1, 2, 3, 4]);

function fontServer(manifest: unknown, file = (_url: string) => new Response(bytes)) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url === `${base}/fonts.json`) return new Response(JSON.stringify(manifest));
    return file(url);
  });
}

describe("PDFium font preparation (#1150)", () => {
  it("selects uncompressed fonts from URL paths and explicit manifest formats #4220", async () => {
    const fetchImpl = fontServer({
      fontList: [
        { id: "WebOne", file: "a.WOFF#Face" },
        { id: "WebTwo", file: "b.WOFF2?v=2#Face" },
        { id: "OpenType", file: "c.OTF#Face" },
        { id: "TrueType", file: "d.TTF?v=3#Face" },
        { id: "ExplicitOpenType", file: "raw.WOFF2#Face", format: "opentype" },
        { id: "ExplicitWebOnly", file: "wrapped.TTF#Face", format: "woff2" },
      ],
    });
    const { fonts, match } = await loadPdfiumFonts(base, fetchImpl);
    expect(fonts.map(({ id }) => id)).toEqual(["OpenType", "TrueType", "ExplicitOpenType"]);
    expect(match("WebOne", false)).toBeUndefined();
    expect(match("ExplicitWebOnly", false)).toBeUndefined();
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      `${base}/fonts.json`,
      `${base}/c.OTF#Face`,
      `${base}/d.TTF?v=3#Face`,
      `${base}/raw.WOFF2#Face`,
    ]);
  });

  it("resolves a face synchronously with direct, exact, wildcard, Korean and optional fallback rules", async () => {
    const fetchImpl = fontServer({
      fontList: [
        { id: "NotoSansKR", family: "Noto Sans KR", file: "sans.ttf" },
        { id: "NotoSerifKR", family: "Noto Serif KR", file: "serif.otf" },
        { id: "display", family: "Report Heading", file: "display.ttf" },
      ],
      matchPatterns: [
        { type: "exact", match: "Malgun Gothic", target: "display" },
        { type: "wildcard", match: "My*Gothic?", target: "Noto Serif KR" },
      ],
      fallback: "display",
    });
    const { fonts, match } = await loadPdfiumFonts(`${base}/`, fetchImpl);
    const [sans, serif, display] = fonts;
    expect(fonts).toHaveLength(3);
    expect(match("NOTOSANSKR", false)).toBe(sans);
    expect(match("ABCDEF+Report Heading", false)).toBe(display);
    expect(match("malgun gothic", false)).toBe(display);
    expect(match("My Book Gothic1", false)).toBe(serif);
    expect(match("MalgunGothic-Bold", false)).toBe(sans);
    expect(match("@맑은 고딕", false)).toBe(sans);
    expect(match("바탕체", false)).toBe(serif);
    expect(match("Unlisted", false)).toBeUndefined();
    expect(match("Unlisted")).toBe(display);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("selects Hamchorom serif and sans faces in PDFium's default mapper #4223", async () => {
    const fontList = [
      { id: "NotoSansKR", family: "Noto Sans KR", file: "sans.ttf" },
      { id: "NotoSerifKR", family: "Noto Serif KR", file: "serif.ttf" },
      { id: "Host", family: "Custom Family", file: "host.ttf" },
    ];
    const fetchImpl = fontServer({
      fontList,
      matchPatterns: [{ type: "exact", match: "HCR Batang Ext", target: "Host" }],
    });
    const { match } = await loadPdfiumFonts(base, fetchImpl);
    expect(match("ABCDEF+HCRBatang-Bold", false)?.id).toBe("NotoSerifKR");
    expect(match("함초롬바탕".normalize("NFD"), false)?.id).toBe("NotoSerifKR");
    expect(match("HCR Dotum", false)?.id).toBe("NotoSansKR");
    expect(match("HCR Batang Ext", false)?.id).toBe("Host");

    const { match: sansOnly } = await loadPdfiumFonts(
      base,
      fontServer({ fontList: [fontList[0]] }),
    );
    expect(sansOnly("HCR Batang", false)?.id).toBe("NotoSansKR");
  });

  it("matches aliases without fetching the same file twice or loading web-only formats", async () => {
    const fetchImpl = fontServer({
      fontList: [
        { id: "Primary", file: "/local.ttf" },
        { id: "Alias", file: "local.ttf" },
        { id: "Compressed", file: "other.woff2" },
        { id: "Web", file: "file", format: "woff" },
      ],
    });
    const { fonts, match } = await loadPdfiumFonts(base, fetchImpl);
    expect(fonts).toHaveLength(1);
    expect(match("Alias")).toBe(fonts[0]);
    expect(match("Compressed")).toBeUndefined();
    expect(match("Web")).toBeUndefined();
    expect(fetchImpl.mock.calls).toEqual([[`${base}/fonts.json`], [`${base}/local.ttf`]]);
  });

  it("keeps rejected faces and their aliases out of the mapper and uses a valid fallback", async () => {
    const fetchImpl = fontServer({
      fontList: [
        { id: "First", file: "first.ttf" },
        { id: "Alias", file: "first.ttf" },
        { id: "Replacement", file: "second.ttf" },
      ],
      matchPatterns: [{ match: "Heading*", target: "First" }],
      fallback: "Replacement",
    });
    const accept = vi.fn((font: { id: string }) => font.id === "Replacement");
    const { fonts, match } = await loadPdfiumFonts(base, fetchImpl, accept);
    expect(accept).toHaveBeenCalledTimes(2);
    expect(fonts.map((font) => font.id)).toEqual(["Replacement"]);
    for (const face of ["First", "Alias", "Heading Bold"]) {
      expect(match(face, false)).toBeUndefined();
      expect(match(face)).toBe(fonts[0]);
    }
  });

  it.each(["public", "worker"])(
    "applies the WebFontLoader limits and origin in %s loading",
    async (mode) => {
      const oversize = new Response(null, {
        headers: { "content-length": String(MAX_CUSTOM_FONT_BYTES + 1) },
      });
      const read = vi.spyOn(oversize, "arrayBuffer");
      const fetchImpl = fontServer(
        {
          fontList: [
            { id: "NotoSansKR", file: "https://other.example.test/font.ttf" },
            { id: "NotoSansKR", file: "large.ttf" },
            { id: "NotoSansKR", file: "empty.ttf" },
            { id: "NotoSansKR", file: "missing.ttf" },
            { id: "NotoSansKR", file: `${base}/available.ttf` },
          ],
        },
        (url) => {
          if (url.endsWith("large.ttf")) return oversize;
          if (url.endsWith("empty.ttf")) return new Response(null);
          if (url.endsWith("missing.ttf")) throw new TypeError("Offline");
          return new Response(bytes);
        },
      );
      const fonts =
        mode === "worker"
          ? (await loadPdfiumFonts(base, fetchImpl)).fonts
          : await preloadCustomFontManifest(base, fetchImpl);
      expect(fonts).toMatchObject([{ id: "NotoSansKR", fileName: `${base}/available.ttf`, bytes }]);
      expect(read).not.toHaveBeenCalled();
      expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
        `${base}/fonts.json`,
        `${base}/large.ttf`,
        `${base}/empty.ttf`,
        `${base}/missing.ttf`,
        `${base}/available.ttf`,
      ]);
    },
  );

  it("keeps the manifest entry cap and does not select a missing fallback", async () => {
    const fontList = Array.from({ length: 256 }, (_, n) => ({ id: `Family${n}`, file: "one.ttf" }));
    fontList.push({ id: "More", file: "extra.ttf" });
    const fetchImpl = fontServer({ fontList, fallback: "More" });
    const { fonts, match } = await loadPdfiumFonts(base, fetchImpl);
    expect(match("Family255")).toBe(fonts[0]);
    expect(match("More")).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps PDFium's own fallback when the optional manifest is missing", async () => {
    const missing = async () => new Response(null, { status: 404 });
    const { fonts, match } = await loadPdfiumFonts(base, missing);
    expect(fonts).toEqual([]);
    expect(match("Gulim")).toBeUndefined();
    await expect(preloadCustomFontManifest(base, missing)).resolves.toEqual([]);
  });

  it("never registers an installed face without a real mapper", () => {
    const add = vi.fn();
    const malloc = vi.fn(() => 64);
    const mounted = mountCustomFontsInPdfium(
      {
        // biome-ignore lint/style/useNamingConvention: Emscripten heap symbol
        HEAPU8: new Uint8Array(1024),
        _malloc: malloc,
        _free: vi.fn(),
        // biome-ignore lint/style/useNamingConvention: PDFium C ABI export
        _FPDF_AddInstalledFont: add,
      },
      [{ id: "Example", family: "Example", fileName: "sample.ttf", bytes }],
    );
    expect(mounted.registeredCount).toBe(0);
    expect(malloc).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
});
