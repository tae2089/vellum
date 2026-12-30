import { SaxesParser } from "saxes";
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

  it("matches a single Unicode code point with a wildcard question mark #4222", () => {
    const single = { match: "A?B", target: "Custom" };
    expect(matchFontPattern("A한B", single)).toBe(true);
    expect(matchFontPattern("a𠀀b", single)).toBe(true);
    expect(matchFontPattern("A𠀀한B", single)).toBe(false);
    expect(matchFontPattern("AB", single)).toBe(false);

    const multiple = { match: "A*B", target: "Custom" };
    expect(matchFontPattern("A𠀀한B", multiple)).toBe(true);
    expect(matchFontPattern("AB", multiple)).toBe(true);
    expect(matchFontPattern("A𠀀B", { ...single, type: "exact" })).toBe(false);
    expect(matchFontPattern("A𠀀B", { ...single, type: "regex", match: "^A.B$" })).toBe(false);
    expect(matchFontPattern("A𠀀B", { ...single, type: "regex", match: "^A..B$" })).toBe(true);
    expect(matchFontPattern("A.+𠀀[B]", { ...single, match: "A.+?[B]" })).toBe(true);
    expect(matchFontPattern("Ax+𠀀[B]", { ...single, match: "A.+?[B]" })).toBe(false);
  });

  it("returns the same default Korean fallback for canonically equivalent names #4221", () => {
    const manifest = parseFontManifest({ ...SAMPLE_MANIFEST, fallback: undefined });
    const pairs = [
      ["바탕", "NotoSerifKR"],
      ["맑은 고딕", "NotoSansKR"],
    ] as const;
    for (const [name, id] of pairs) {
      const composed = resolveFontMatch(name, manifest);
      expect(composed[0]?.id).toBe(id);
      expect(resolveFontMatch(name.normalize("NFD"), manifest)).toEqual(composed);
    }
  });

  it("compares exact and wildcard patterns canonically without rewriting regexes #4221", () => {
    const decomposed = "바탕".normalize("NFD");
    expect(matchFontPattern(decomposed, { match: "바탕", type: "exact", target: "a" })).toBe(true);
    expect(matchFontPattern("바탕체", { match: `${decomposed}*`, target: "a" })).toBe(true);
    expect(
      matchFontPattern(decomposed, { match: `^${decomposed}$`, type: "regex", target: "a" }),
    ).toBe(true);
    expect(matchFontPattern(decomposed, { match: "^..$", type: "regex", target: "a" })).toBe(false);
  });

  it("resolves explicit font IDs and families before patterns, preserving their spelling #4221", () => {
    const id = "가독성".normalize("NFD");
    const family = "바탕".normalize("NFD");
    const manifest = parseFontManifest({
      fontList: [
        { id, family, file: "body.woff2" },
        { id: "fallback", file: "fallback.woff2" },
      ],
      matchPatterns: [
        { match: "바탕*", target: "fallback" },
        { match: "Custom", type: "exact", target: id.normalize("NFC") },
        { match: "Custom*", target: "fallback" },
      ],
    });
    for (const requested of [id, id.normalize("NFC"), family, family.normalize("NFC"), "Custom"]) {
      expect(resolveFontMatch(requested, manifest)).toEqual([{ id, family, file: "body.woff2" }]);
    }
  });

  it("distinguishes Hamchorom serif and sans fallback families #4223", () => {
    const manifest = parseFontManifest(SAMPLE_MANIFEST);
    for (const name of [
      "함초롬바탕",
      "함초롬바탕".normalize("NFD"),
      "함초롬바탕 확장 B",
      "HCR Batang",
      "HCR Batang ExtB Bold",
      "HCRBatang-Bold",
    ]) {
      expect(
        resolveFontMatch(name, manifest).map(({ id }) => id),
        name,
      ).toEqual(["NotoSerifKR"]);
    }
    for (const name of ["함초롬돋움", "HCR Dotum", "HCRDotum-Bold"]) {
      expect(
        resolveFontMatch(name, manifest).map(({ id }) => id),
        name,
      ).toEqual(["NotoSansKR", "NotoSansKR"]);
    }
  });

  it("respects explicit Hamchorom entries and rules and falls back if the serif face is missing #4223", () => {
    const manifest = parseFontManifest({
      ...SAMPLE_MANIFEST,
      fontList: [
        { id: "Installed", family: "함초롬바탕", file: "installed.woff2" },
        ...SAMPLE_MANIFEST.fontList,
      ],
      matchPatterns: [
        { type: "exact", match: "HCR Batang", target: "UnusedFont" },
        ...DEFAULT_KOREAN_FONT_PATTERNS,
      ],
    });
    expect(resolveFontMatch("함초롬바탕", manifest)[0]?.id).toBe("Installed");
    expect(resolveFontMatch("HCR Batang", manifest)[0]?.id).toBe("UnusedFont");
    const withoutSerif = {
      ...manifest,
      fontList: manifest.fontList.filter(({ id }) => id !== "NotoSerifKR"),
      fallback: undefined,
    };
    expect(resolveFontMatch("HCRBatang-Bold", withoutSerif)[0]?.id).toBe("NotoSansKR");
    const hostFallback = {
      ...withoutSerif,
      fontList: withoutSerif.fontList.filter(({ id }) => id !== "NotoSansKR"),
      fallback: "UnusedFont",
    };
    expect(resolveFontMatch("HCRBatang-Bold", hostFallback)[0]?.id).toBe("UnusedFont");
  });

  it("resolves Korean office font names and falls back properly", () => {
    const manifest = parseFontManifest(SAMPLE_MANIFEST);
    expect(resolveFontMatch("Malgun Gothic", manifest).map((e) => e.file)).toEqual([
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

  it("keeps the requested spelling in the document family map #4221", async () => {
    const font = { id: "NotoSerifKR", file: "serif.woff2", family: "Noto Serif KR" };
    const base = "https://fonts.example.test/assets";
    const fetchImpl: typeof fetch = async (url) =>
      String(url) === `${base}/fonts.json`
        ? Response.json({ fontList: [font], matchPatterns: DEFAULT_KOREAN_FONT_PATTERNS })
        : new Response(new Uint8Array([1, 2, 3, 4]));
    const loader = new WebFontLoader({ fetchImpl });
    const decomposed = "바탕".normalize("NFD");
    const result = await loader.loadFontsForDocument([decomposed, "바탕"], base);
    expect(result.familyMap).toEqual(
      new Map([
        [decomposed, font.family],
        ["바탕", font.family],
      ]),
    );
    expect(result.loadedAssets.map(({ entry }) => entry)).toEqual([font]);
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
  it("uses the same quoted and escaped CSS family lists for extraction and replacement #4096", () => {
    const svg = String.raw`<svg xmlns="http://www.w3.org/2000/svg">
      <text id="example" style="font-family:'Noto Sans KR', serif"/>
      <text id="inline" style="font-family:&quot;Italic\&quot; Face, Narrow&quot;, serif"/>
      <text id="attr" font-family="'Display, Narrow', Normal Face, sans-serif"/>
      <text id="literal-quote" font-family="'&quot;Start'"/>
      <style><![CDATA[
        .sample { font-family: North\2c  Face, Last\,Face, 'O\27 Reilly', serif; }
        .generic { font-family: serif; }
        .literal { font-family: 'serif'; }
      ]]></style>
    </svg>`;
    expect([...extractSvgFontFamilies(svg)]).toEqual([
      "Noto Sans KR",
      'Italic" Face, Narrow',
      "Display, Narrow",
      "Normal Face",
      '"Start',
      "North, Face",
      "Last,Face",
      "O'Reilly",
      "serif",
    ]);
    const mapping = new Map([
      ["Noto Sans KR", "Noto Match"],
      ['Italic" Face, Narrow', "Inline Match"],
      ["Display", "Wrong Split"],
      ["Display, Narrow", "Attr Match"],
      ['"Start', "Literal Quote Match"],
      ["Start", "Unquoted Match"],
      ["North, Face", "Sheet Match"],
      ["Last,Face", "Second Match"],
      ["serif", "Literal Serif"],
    ]);
    const rewritten = rewriteSvgWithWebFonts(svg, mapping, [], false);
    expect(rewritten).toContain(`style="font-family:'Noto Match', sans-serif"`);
    expect(rewritten).toContain(`style="font-family:'Inline Match', sans-serif"`);
    expect(rewritten).toContain(`font-family="'Attr Match', sans-serif"`);
    expect(rewritten).toContain(`font-family="'Literal Quote Match', sans-serif"`);
    expect(rewritten).toContain(".sample { font-family: 'Sheet Match', sans-serif; }");
    expect(rewritten).toContain(".generic { font-family: serif; }");
    expect(rewritten).toContain(".literal { font-family: 'Literal Serif', sans-serif; }");
  });

  it("serializes matched family names consistently in declarations and embedded faces", () => {
    const svg = `<svg><text font-family="Original"/></svg>`;
    const family = String.raw`Display, "Quoted" O'Reilly\Name`;
    const assets = [
      {
        entry: { id: "Sample", family, file: "sample.woff2" },
        bytes: new Uint8Array([0x77, 0x4f, 0x46, 0x32]),
        mimeType: "font/woff2",
        format: "woff2" as const,
      },
    ];
    const rewritten = rewriteSvgWithWebFonts(svg, new Map([["Original", family]]), assets, true);
    expect(rewritten).toContain(
      String.raw`@font-face{font-family:"Display, \"Quoted\" O'Reilly\\Name";`,
    );
    expect(rewritten).toContain(
      String.raw`font-family="'Display, &quot;Quoted&quot; O\'Reilly\\Name'"`,
    );
    expect([...extractSvgFontFamilies(rewritten)]).toEqual([family]);
  });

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
        text { font-family: &quot;Escaped &amp; Co&quot; /* keep */; }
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
        .replace("&quot;Escaped &amp; Co&quot; /* keep */", "'Z' /* keep */"),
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
