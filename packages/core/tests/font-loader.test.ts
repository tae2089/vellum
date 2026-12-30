import { describe, expect, it, vi } from "vitest";
import { fontFormatToMimeType, inferFontFormat } from "../src/fonts/font-manifest.js";
import {
  DEFAULT_KOREAN_FONT_PATTERNS,
  extractSvgFontFamilies,
  matchFontPattern,
  parseFontManifest,
  resolveFontMatch,
  rewriteSvgWithWebFonts,
  WebFontLoader,
} from "../src/index.js";

const SAMPLE_MANIFEST = {
  fontList: [
    { id: "NotoSansKR", family: "Noto Sans KR", file: "noto-sans-kr.woff2", weight: "400" },
    { id: "NotoSansKR", family: "Noto Sans KR", file: "noto-sans-kr-bold.woff2", weight: "700" },
    { id: "NotoSerifKR", family: "Noto Serif KR", file: "noto-serif-kr.woff2" },
    { id: "UnusedFont", family: "Unused Font", file: "unused.woff2" },
  ],
  matchPatterns: DEFAULT_KOREAN_FONT_PATTERNS,
  fallback: "NotoSansKR",
};

describe("font-manifest", () => {
  it.each([
    ["fonts/a.WOFF2#Regular", "woff2", "font/woff2"],
    ["https://assets.example.test/a.WOFF?rev=1#Regular", "woff", "font/woff"],
    ["./a.OTF#Face?variant=.woff2", "opentype", "font/otf"],
    ["/a.TTF?cache=1#Face", "truetype", "font/ttf"],
    ["file?download=a.woff2#face", "truetype", "font/ttf"],
    ["https://assets.woff2#face", "truetype", "font/ttf"],
  ])("infers format and MIME from the font URL path %s #4220", (url, format, mimeType) => {
    const inferred = inferFontFormat(url);
    expect(inferred).toBe(format);
    expect(fontFormatToMimeType(inferred)).toBe(mimeType);
  });

  it("parses valid entries and ignores malformed items", () => {
    const manifest = parseFontManifest({
      fontList: [
        { id: "Body", file: "body.woff2", format: "woff2" },
        { id: "", file: "broken.woff2" },
        "not-an-object",
      ],
      matchPatterns: [{ match: "Malgun*", target: "Body", type: "Wildcard" }, { match: "bad" }],
      fallback: "Body",
    });
    expect(manifest.fontList).toHaveLength(1);
    expect(manifest.fontList[0]?.family).toBe("Body");
    expect(manifest.matchPatterns).toEqual([
      { match: "Malgun*", target: "Body", type: "wildcard" },
    ]);
    expect(manifest.fallback).toBe("Body");
  });

  it("matches exact, wildcard, and regex patterns", () => {
    expect(
      matchFontPattern("맑은 고딕", { match: "맑은*고딕*", target: "A", type: "wildcard" }),
    ).toBe(true);
    expect(
      matchFontPattern("Malgun Gothic", { match: "Malgun*Gothic*", target: "A", type: "wildcard" }),
    ).toBe(true);
    expect(matchFontPattern("Arial", { match: "arial", target: "A", type: "exact" })).toBe(true);
    expect(
      matchFontPattern("Custom-123", { match: "^custom-\\d+$", target: "A", type: "regex" }),
    ).toBe(true);
    expect(matchFontPattern("Invalid", { match: "[unclosed", target: "A", type: "regex" })).toBe(
      false,
    );
  });

  it("resolves Korean office font names and falls back properly", () => {
    const manifest = parseFontManifest(SAMPLE_MANIFEST);
    expect(resolveFontMatch("Malgun Gothic", manifest).map((e) => e.file)).toEqual([
      "noto-sans-kr.woff2",
      "noto-sans-kr-bold.woff2",
    ]);
    expect(resolveFontMatch("함초롬바탕", manifest).map((e) => e.file)).toEqual([
      "noto-sans-kr.woff2",
      "noto-sans-kr-bold.woff2",
    ]);
    expect(resolveFontMatch("바탕체", manifest).map((e) => e.file)).toEqual([
      "noto-serif-kr.woff2",
    ]);
    expect(resolveFontMatch("UnknownCorpFont", manifest).map((e) => e.file)).toEqual([
      "noto-sans-kr.woff2",
      "noto-sans-kr-bold.woff2",
    ]);
  });
});

describe("WebFontLoader", () => {
  it("keeps font request URLs and uses declared format before the path #4220", async () => {
    const base = "https://fonts.example.test/assets";
    const fontList = [
      { id: "WebTwo", file: "fonts/a.WOFF2#Regular" },
      { id: "WebOne", file: "b.WOFF?rev=1#Italic" },
      { id: "OpenType", file: "c.OTF#Face?x=.woff2" },
      { id: "TrueType", file: "d.TTF?v=2#Face" },
      { id: "Declared", file: "e.WOFF2#Face", format: "opentype" },
    ];
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      String(input) === `${base}/fonts.json`
        ? Response.json({ fontList })
        : new Response(new Uint8Array([1, 2, 3, 4])),
    );
    const loader = new WebFontLoader({ fetchImpl });
    const result = await loader.loadFontsForDocument(
      fontList.map(({ id }) => id),
      base,
    );
    expect(result.loadedAssets.map(({ format, mimeType }) => [format, mimeType])).toEqual([
      ["woff2", "font/woff2"],
      ["woff", "font/woff"],
      ["opentype", "font/otf"],
      ["truetype", "font/ttf"],
      ["opentype", "font/otf"],
    ]);
    expect(result.loadedAssets.map(({ entry }) => entry.file)).toEqual(
      fontList.map(({ file }) => file),
    );
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      `${base}/fonts.json`,
      ...fontList.map(({ file }) => `${base}/${file}`),
    ]);
  });

  it("fetches only matched font files and caches manifest and binaries", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/fonts.json")) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    });

    const loader = new WebFontLoader({ fetchImpl: mockFetch as unknown as typeof fetch });
    const first = await loader.loadFontsForDocument(["Malgun Gothic"], "/custom-fonts/");
    const second = await loader.loadFontsForDocument(["맑은 고딕"], "/custom-fonts");

    expect(first.familyMap.get("Malgun Gothic")).toBe("Noto Sans KR");
    expect(second.familyMap.get("맑은 고딕")).toBe("Noto Sans KR");
    expect(requestedUrls).toEqual([
      "/custom-fonts/fonts.json",
      "/custom-fonts/noto-sans-kr.woff2",
      "/custom-fonts/noto-sans-kr-bold.woff2",
    ]);
    expect(requestedUrls.some((u) => u.includes("unused.woff2"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("noto-serif-kr.woff2"))).toBe(false);
  });

  it("degrades gracefully when fonts.json returns 404", async () => {
    const mockFetch = vi.fn(async () => new Response("Not found", { status: 404 }));
    const loader = new WebFontLoader({ fetchImpl: mockFetch as unknown as typeof fetch });
    const result = await loader.loadFontsForDocument(["Malgun Gothic"], "/missing-fonts");
    expect(result.familyMap.size).toBe(0);
    expect(result.loadedAssets).toHaveLength(0);
  });
});

describe("SVG font utilities", () => {
  it("extracts font families and injects base64 @font-face rules", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><text font-family="'함초롬돋움', sans-serif" style="font-family: Malgun Gothic, serif;">안녕</text></svg>`;
    const extracted = [...extractSvgFontFamilies(svg)];
    expect(extracted).toEqual(["함초롬돋움", "Malgun Gothic"]);

    const familyMap = new Map([
      ["함초롬돋움", "Noto Sans KR"],
      ["Malgun Gothic", "Noto Sans KR"],
    ]);
    const loadedAssets = [
      {
        entry: { id: "NotoSansKR", family: "Noto Sans KR", file: "noto.woff2", weight: "400" },
        bytes: new Uint8Array([0x77, 0x4f, 0x46, 0x32]),
        mimeType: "font/woff2",
        format: "woff2" as const,
      },
    ];

    const withFallback = rewriteSvgWithWebFonts(svg, familyMap, loadedAssets, false);
    expect(withFallback).toContain("@font-face");
    expect(withFallback).toContain("data:font/woff2;base64,d09GMg==");
    expect(withFallback).toContain(`font-family="'Noto Sans KR', sans-serif"`);
    expect(withFallback).toContain(`font-family:'Noto Sans KR', sans-serif`);

    const strict = rewriteSvgWithWebFonts(svg, familyMap, loadedAssets, true);
    expect(strict).toContain(`font-family="'Noto Sans KR'"`);
    expect(strict).toContain(`font-family:'Noto Sans KR';`);
  });
});
