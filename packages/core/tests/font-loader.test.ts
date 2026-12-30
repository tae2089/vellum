import { SaxesParser } from "saxes";
import { describe, expect, it, vi } from "vitest";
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
  it("uses only SVG font declarations, preserving comments and metadata #4219", () => {
    const untouched = `<!-- <text font-family="Ghost"/> -->
      <metadata><text font-family="Metadata"><![CDATA[font-family: MetaText]]></text></metadata>
      <text data-font-family="Meta" data-style="font-family: DataStyle"
        aria-label="font-family: Label">The text says font-family: Body;</text>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">
      ${untouched}
      <text font-family="A" style="--font-family: Custom; font-family: Inline">Hi</text>
      <style><![CDATA[/* font-family: GhostCss; */
        text[data-note="font-family: Selector"] { font-family: Sheet; }
      ]]></style>
    </svg>`;
    const families = new Map(
      [
        "Ghost",
        "Metadata",
        "MetaText",
        "Meta",
        "DataStyle",
        "Label",
        "Body",
        "A",
        "Custom",
        "Inline",
        "GhostCss",
        "Selector",
        "Sheet",
      ].map((name) => [name, "Mapped"]),
    );
    expect([...extractSvgFontFamilies(svg)]).toEqual(["A", "Inline", "Sheet"]);
    expect(rewriteSvgWithWebFonts(svg, families, [], false)).toBe(
      svg
        .replace('font-family="A"', "font-family=\"'Mapped', sans-serif\"")
        .replace("font-family: Inline", "font-family: 'Mapped', sans-serif")
        .replace("font-family: Sheet", "font-family: 'Mapped', sans-serif"),
    );
  });

  it("locates CSS declarations in XML text and preserves encoded strings and unrelated nodes", () => {
    const svg = `<v:svg xmlns:v="http://www.w3.org/2000/svg" xmlns:x="urn:other">
      <v:text style='content:&quot;font-family: Ghost;&quot;; font-family&#58; A !important'
        x:font-family="Foreign">font-family: Body</v:text>
      <v:style>
        <![CDATA[v|text { font-family: Sheet; }]]>
        <!-- font-family: XmlComment -->
        text { font-family: Escaped &amp; Co /* keep */; }
      </v:style>
    </v:svg>`;
    const families = new Map([
      ["Ghost", "Ignored"],
      ["Foreign", "Ignored"],
      ["A", "X"],
      ["Sheet", "Y"],
      ["Escaped & Co", "Z"],
    ]);
    expect([...extractSvgFontFamilies(svg)]).toEqual(["A", "Sheet", "Escaped & Co"]);
    expect(rewriteSvgWithWebFonts(svg, families, [], true)).toBe(
      svg
        .replace("A !important", "&apos;X&apos; !important")
        .replace("font-family: Sheet", "font-family: 'Y'")
        .replace("Escaped &amp; Co /* keep */", "'Z' /* keep */"),
    );
  });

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
    expect(withFallback).toContain(`font-family: 'Noto Sans KR', sans-serif`);

    const strict = rewriteSvgWithWebFonts(svg, familyMap, loadedAssets, true);
    expect(strict).toContain(`font-family="'Noto Sans KR'"`);
    expect(strict).toContain(`font-family: 'Noto Sans KR';`);
  });

  it.each([
    ['<svg aria-label="A > B">', "<text>hi</text></svg>", "style", ""],
    ["<!-- <svg> --><svg aria-label='A > B' />", "", "style", ""],
    [
      '<?xml version="1.0"?><?svg-test <svg> ?><!-- <svg> --><v:svg xmlns:v="http://www.w3.org/2000/svg" aria-label="A > B"/>',
      "",
      "v:style",
      "http://www.w3.org/2000/svg",
    ],
  ])(
    "inserts one style inside the true SVG root of %s #4218",
    (opening, tail, style, namespace) => {
      const assets = [
        {
          entry: { id: "Sample", family: "Sample", file: "sample.woff2" },
          bytes: new Uint8Array([0x77, 0x4f, 0x46, 0x32]),
          mimeType: "font/woff2",
          format: "woff2" as const,
        },
      ];
      const result = rewriteSvgWithWebFonts(opening + tail, new Map(), assets, false);
      const tags: string[] = [];
      const styles: string[] = [];
      const comments: string[] = [];
      const rootLabels: string[] = [];
      const parser = new SaxesParser({ xmlns: true });
      parser.on("comment", (value) => comments.push(value));
      parser.on("opentag", (tag) => {
        if (tags.length === 0) rootLabels.push(tag.attributes["aria-label"]?.value ?? "");
        if (tag.local === "style") {
          expect(tags).toHaveLength(1);
          expect(tag.uri).toBe(namespace);
          styles.push(tag.name);
        }
        tags.push(tag.name);
      });
      parser.on("closetag", () => tags.pop());
      parser.write(result).close();

      expect(rootLabels).toEqual(["A > B"]);
      expect(comments).toEqual(opening.includes("<!--") ? [" <svg> "] : []);
      expect(styles).toEqual([style]);
      expect(result.endsWith(tail)).toBe(true);
    },
  );
});
