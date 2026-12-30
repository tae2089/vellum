import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildKoreanTestFont } from "../../../tests/e2e/korean-font-fixture.js";
import { VellumError } from "../src/errors.js";
import {
  createPdfFromCsv,
  createPdfFromHtml,
  createPdfFromMarkdown,
  MAX_CONVERT_INPUT_CHARS,
} from "../src/pdf-convert-extract.js";
import { convertHtmlToFormattedLines } from "../src/pdf-convert-html.js";
import {
  type ConvertScanStats,
  convertMarkdownToFormattedLines,
  parseInlineMarkdownRuns,
} from "../src/pdf-convert-inline.js";
import { decodeHtmlEntities, stripInlineMarkdown } from "../src/pdf-convert-text.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const Dirname = dirname(fileURLToPath(import.meta.url));
const WASM_JS = resolve(Dirname, "../assets/wasm/pdfium.js");
const WASM_BIN = resolve(Dirname, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = existsSync(WASM_JS) && existsSync(WASM_BIN);
const KOREAN_TTF = [
  "/System/Library/Fonts/Supplemental/AppleGothic.ttf",
  "/System/Library/Fonts/AppleGothic.ttf",
].find((p) => existsSync(p));

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface PdfiumMod {
  HEAPU8: Uint8Array;
  HEAPF64: Float64Array;
  _malloc: (n: number) => number;
  _free: (p: number) => void;
  _FPDF_InitLibrary: () => void;
  _FPDF_LoadMemDocument: (p: number, len: number, pw: number) => number;
  _FPDF_CloseDocument: (d: number) => void;
  _FPDF_LoadPage: (d: number, i: number) => number;
  _FPDF_ClosePage: (p: number) => void;
  _FPDFText_LoadPage: (p: number) => number;
  _FPDFText_ClosePage: (tp: number) => void;
  _FPDFText_CountChars: (tp: number) => number;
  _FPDFText_GetUnicode: (tp: number, i: number) => number;
  _FPDFText_GetCharBox: (
    tp: number,
    i: number,
    l: number,
    r: number,
    b: number,
    t: number,
  ) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

async function loadPdfium(): Promise<PdfiumMod> {
  const script = readFileSync(WASM_JS, "utf8");
  const wasmBinary = readFileSync(WASM_BIN);
  return new Promise((res) => {
    const mod: Record<string, unknown> = {
      wasmBinary,
      onRuntimeInitialized: () => res(mod as unknown as PdfiumMod),
    };
    new Function("Module", "require", "__dirname", "__filename", script)(
      mod,
      () => ({}),
      dirname(WASM_JS),
      WASM_JS,
    );
  });
}

function extractPdfTextAndCharX(
  pdfium: PdfiumMod,
  bytes: Uint8Array,
): { text: string; chars: Array<{ ch: string; left: number }> } {
  const ptr = pdfium._malloc(bytes.byteLength);
  pdfium.HEAPU8.set(bytes, ptr);
  const doc = pdfium._FPDF_LoadMemDocument(ptr, bytes.byteLength, 0);
  const page = pdfium._FPDF_LoadPage(doc, 0);
  const tp = pdfium._FPDFText_LoadPage(page);
  const count = pdfium._FPDFText_CountChars(tp);
  const boxPtr = pdfium._malloc(32);
  let text = "";
  const chars: Array<{ ch: string; left: number }> = [];
  for (let i = 0; i < count; i++) {
    const code = pdfium._FPDFText_GetUnicode(tp, i);
    if (code > 0) {
      const ch = String.fromCharCode(code);
      text += ch;
      if (pdfium._FPDFText_GetCharBox(tp, i, boxPtr, boxPtr + 8, boxPtr + 16, boxPtr + 24)) {
        chars.push({ ch, left: pdfium.HEAPF64[boxPtr >> 3] ?? 0 });
      }
    }
  }
  pdfium._free(boxPtr);
  pdfium._FPDFText_ClosePage(tp);
  pdfium._FPDF_ClosePage(page);
  pdfium._FPDF_CloseDocument(doc);
  pdfium._free(ptr);
  return { text, chars };
}

function extractPdfText(pdfium: PdfiumMod, bytes: Uint8Array): string {
  return extractPdfTextAndCharX(pdfium, bytes).text;
}

describe("Phase 97-1 — #1220 HTML to PDF conversion fixes", () => {
  it("excludes <head>/<title>/<style>/<script>, collapses whitespace outside <pre>, and breaks all block tags", () => {
    const html = `<!DOCTYPE html>
<html>
  <head>
    <title>Window Title</title>
    <meta charset="utf-8" />
    <style>body { color: red; }</style>
    <script>console.log("hidden")</script>
  </head>
  <body>
    <header>Top Header</header>
    <h3>1. Purpose</h3>
    <section>
      This agreement
      covers   synthetic    services.
    </section>
    <article>Article body</article>
    <blockquote>Quoted text</blockquote>
    <dl><dt>Term</dt><dd>Definition</dd></dl>
    <ol>
      <li>First</li>
      <li>Second<ul><li>Nested</li></ul></li>
      <li>Third</li>
    </ol>
    <ol start="5"><li>Fifth</li><li>Sixth</li></ol>
    <pre>
  keep   spaces
    indent
</pre>
    <footer>End</footer>
  </body>
</html>`;
    const lines = convertHtmlToFormattedLines(html, 11);
    const texts = lines.map((l) => l.text);
    expect(texts).not.toContain("Window Title");
    expect(texts.some((t) => t.includes("color: red"))).toBe(false);
    expect(texts.some((t) => t.includes("console.log"))).toBe(false);
    expect(texts).toEqual([
      "Top Header",
      "1. Purpose",
      "This agreement covers synthetic services.",
      "Article body",
      "Quoted text",
      "Term",
      "Definition",
      "1. First",
      "2. Second",
      "- Nested",
      "3. Third",
      "5. Fifth",
      "6. Sixth",
      "  keep   spaces",
      "    indent",
      "End",
    ]);
    expect(lines[1]).toMatchObject({ size: 14, bold: true });

    // Inline adjacent block boundary regression from #1220
    expect(
      convertHtmlToFormattedLines("<h4>Title</h4>Body<blockquote>Quote</blockquote>End", 11).map(
        (l) => l.text,
      ),
    ).toEqual(["Title", "Body", "Quote", "End"]);
  });

  it.each([
    [
      '<ol data-start="9" START="3"><li>X</li><li value="8">Y</li><li>Z</li></ol>',
      ["3. X", "8. Y", "9. Z"],
    ],
    ["<ol reversed start=3><li>X</li><li>Y</li></ol>", ["3. X", "2. Y"]],
    ['<ol start="-1"><li>X</li><li>Y</li></ol>', ["-1. X", "0. Y"]],
    [
      "<ol reversed><li>Outer<ol start=7><li>Inner</li></ol></li><li>Next</li></ol>",
      ["2. Outer", "7. Inner", "1. Next"],
    ],
    ["<ol reversed><li>X</li><li value=-2>Y</li><li>Z</li></ol>", ["3. X", "-2. Y", "-3. Z"]],
    ["<ol data-reversed data-start=9><li data-value=12>X</li><li>Y</li></ol>", ["1. X", "2. Y"]],
  ])("uses HTML ordered-list numbering for %s", (html, expected) => {
    expect(convertHtmlToFormattedLines(html, 11).map((line) => line.text)).toEqual(expected);
  });

  it("decodes uppercase and lowercase hexadecimal character references identically", () => {
    const html = "<p>&#X41; &#x41; &#X1F600; &#x1F600; &#X110000; &#x110000;</p>";
    expect(convertHtmlToFormattedLines(html, 11).map((line) => line.text)).toEqual([
      "A A 😀 😀 &#X110000; &#x110000;",
    ]);
    expect(decodeHtmlEntities("&#X110000; &#x110000;")).toBe("\uFFFD \uFFFD");
    expect(decodeRawLatin1(createPdfFromHtml("<p>&#X41; &#x41;</p>"))).toContain("(A A)");
  });

  it("keeps invalid numeric character references literal in HTML PDF without throwing RangeError", () => {
    const html = "<p>OK &#99999999; &#x110000; &#xD800; &#0; &#xFFFF; &#65; END</p>";
    const lines = convertHtmlToFormattedLines(html, 11);
    expect(lines.map((l) => l.text)).toEqual([
      "OK &#99999999; &#x110000; &#xD800; &#0; &#xFFFF; A END",
    ]);
    const raw = decodeRawLatin1(createPdfFromHtml(html));
    expect(raw).toContain("(OK &#99999999; &#x110000; &#xD800; &#0; &#xFFFF; A END)");

    // Default decodeHtmlEntities preserves #1333 U+FFFD contract
    expect(decodeHtmlEntities("x&#99999999;y")).toBe("x\uFFFDy");
    expect(decodeHtmlEntities("x&#99999999;y", { preserveInvalidNumeric: true })).toBe(
      "x&#99999999;y",
    );
  });

  it("sanitizes non-ASCII Korean text to '_' when allowAsciiFallback is enabled without ttfFontBytes", () => {
    const raw = decodeRawLatin1(createPdfFromHtml("<p>계약 A</p>", { allowAsciiFallback: true }));
    expect(raw).toContain("(__ A)");
    expect(raw).not.toContain("계약");
    const match = /\(([^)]*)\) Tj/.exec(raw);
    expect(match?.[1]).toBe("__ A");
  });

  it.skipIf(!hasPdfiumWasm || !KOREAN_TTF)(
    "renders realistic Korean web page HTML without '?' or leaked <title> via real PDFium WASM",
    async () => {
      const ttfBytes = new Uint8Array(readFileSync(KOREAN_TTF ?? ""));
      const html = `<!DOCTYPE html>
<html>
  <head><title>창 제목</title></head>
  <body>
    <h3>1. 계약 목적</h3>
    <section>
      이 계약은
      용역에 관한 것이다.
    </section>
    <h4>제목</h4>본문<blockquote>인용</blockquote>끝
    <ol><li>하나</li><li>둘</li></ol>
    <p>잘못된 참조: &#99999999;</p>
  </body>
</html>`;
      const pdfBytes = createPdfFromHtml(html, { ttfFontBytes: ttfBytes });
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const text = extractPdfText(pdfium, pdfBytes).replace(/\r\n/g, "\n");
      expect(text).not.toContain("창 제목");
      expect(text).not.toContain("?");
      expect(text).toContain("1. 계약 목적");
      expect(text).toContain("이 계약은 용역에 관한 것이다.");
      expect(text).toContain("1. 하나");
      expect(text).toContain("2. 둘");
      expect(text).toContain("&#99999999;");
    },
  );
});

describe("Phase 97-1 — #1222 Markdown fenced code blocks, headings h3–h6, and links", () => {
  it("preserves fenced code block text and indentation verbatim and omits delimiters", () => {
    const md = [
      "```bash",
      "# rm -rf",
      "x = a*b*c",
      "    indent",
      "```",
      "",
      "~~~python",
      "def f():",
      "    return 2*3*4",
      "~~~",
    ].join("\n");
    const lines = convertMarkdownToFormattedLines(md, 11);
    expect(lines.map((l) => l.text)).toEqual([
      "# rm -rf",
      "x = a*b*c",
      "    indent",
      " ",
      "def f():",
      "    return 2*3*4",
    ]);
    const pdfRaw = decodeRawLatin1(createPdfFromMarkdown(md));
    expect(pdfRaw).not.toContain("```");
    expect(pdfRaw).not.toContain("~~~");
    expect(pdfRaw).toMatch(/\/F1 11 Tf[^\n]+\(# rm -rf\)/);
    expect(pdfRaw).toMatch(/\/F1 11 Tf[^\n]+\(x = a\*b\*c\)/);
    expect(pdfRaw).toMatch(/\/F1 11 Tf[^\n]+\( {4}indent\)/);
  });

  it("handles ###–###### headings, rejects #######, and formats [label](url) links", () => {
    const md = [
      "### Heading 3",
      "#### Heading 4",
      "##### Heading 5",
      "###### Heading 6",
      "####### Not Heading",
      "See [Vellum Docs](https://example.com/docs) and [https://example.com](https://example.com).",
      "Empty [Label]() and invalid [a] (b) and [c](d e).",
    ].join("\n");
    const lines = convertMarkdownToFormattedLines(md, 11);
    expect(lines[0]).toMatchObject({ text: "Heading 3", size: 14, bold: true });
    expect(lines[1]).toMatchObject({ text: "Heading 4", size: 13, bold: true });
    expect(lines[2]).toMatchObject({ text: "Heading 5", size: 12, bold: true });
    expect(lines[3]).toMatchObject({ text: "Heading 6", size: 11, bold: true });
    expect(lines[4]).toMatchObject({ text: "####### Not Heading", size: 11, bold: false });
    expect(lines[5]?.text).toBe(
      "See Vellum Docs (https://example.com/docs) and https://example.com.",
    );
    expect(lines[6]?.text).toBe("Empty Label and invalid [a] (b) and [c](d e).");
    expect(stripInlineMarkdown("`a*b`").text).toBe("a*b");
  });

  it.skipIf(!hasPdfiumWasm)(
    "extracts exact fenced code block text and visual indent via real PDFium WASM",
    async () => {
      const md = "```\n# rm -rf\nx = a*b*c\n    indent\n```\n### Sub\n[Docs](https://example.com)";
      const pdfBytes = createPdfFromMarkdown(md);
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const { text, chars } = extractPdfTextAndCharX(pdfium, pdfBytes);
      expect(text).not.toContain("```");
      expect(text).toContain("# rm -rf");
      expect(text).toContain("x = a*b*c");
      expect(text).toContain("indent");
      expect(text).toContain("Sub");
      expect(text).toContain("Docs (https://example.com)");
      // PDFium collapses consecutive ASCII space code points inside a single Tj during text extraction,
      // so verify real visual glyph indentation directly from FPDFText_GetCharBox.
      const hashX = chars.find((c) => c.ch === "#")?.left ?? 0;
      const indentStart = chars.find((c) => c.ch === "i")?.left ?? 0;
      expect(indentStart - hashX).toBeGreaterThan(10);
    },
  );
});

describe("Phase 97-1 — #1490 linear O(n) scaling & input size cap", () => {
  it("scales linearly (2x input ≈ 2x steps) for unclosed Markdown markers", () => {
    const cases = [
      (n: number) => "**a ".repeat(n),
      (n: number) => "*a ".repeat(n),
      (n: number) => "__a ".repeat(n),
      (n: number) => "`a ".repeat(n),
      (n: number) => "[a](x ".repeat(n),
      (n: number) => `${"\\".repeat(n)}*`,
    ];
    for (const makeInput of cases) {
      const s1: ConvertScanStats = { steps: 0 };
      const s2: ConvertScanStats = { steps: 0 };
      parseInlineMarkdownRuns(makeInput(2000), s1);
      parseInlineMarkdownRuns(makeInput(4000), s2);
      const ratio = s2.steps / s1.steps;
      expect(ratio).toBeGreaterThanOrEqual(1.8);
      expect(ratio).toBeLessThanOrEqual(2.3);
    }
  });

  it("scales linearly for unclosed HTML tags, comments, and skip-content blocks", () => {
    const cases: Array<{ make: (n: number) => string; expectFullScan: boolean }> = [
      { make: (n) => "<style>".repeat(n), expectFullScan: true },
      { make: (n) => "<script>".repeat(n), expectFullScan: true },
      { make: (n) => "<head>".repeat(n), expectFullScan: true },
      { make: (n) => "<!-- ".repeat(n), expectFullScan: false },
      { make: (n) => '<div title="x'.repeat(n), expectFullScan: true },
      { make: (n) => "<p>text</p>".repeat(n), expectFullScan: true },
    ];
    for (const { make, expectFullScan } of cases) {
      const s1: ConvertScanStats = { steps: 0 };
      const s2: ConvertScanStats = { steps: 0 };
      convertHtmlToFormattedLines(make(2000), 11, s1);
      convertHtmlToFormattedLines(make(4000), 11, s2);
      const ratio = s2.steps / s1.steps;
      if (expectFullScan) expect(ratio).toBeGreaterThanOrEqual(1.8);
      expect(ratio).toBeLessThanOrEqual(2.3);
    }
  });

  it("throws VellumError(PDF_DATA_LIMIT_EXCEEDED) when input exceeds MAX_CONVERT_INPUT_CHARS", () => {
    const oversized = "a".repeat(MAX_CONVERT_INPUT_CHARS + 1);
    for (const fn of [
      () => createPdfFromMarkdown(oversized),
      () => createPdfFromHtml(oversized),
      () => convertHtmlToFormattedLines(oversized, 11),
      () => createPdfFromCsv(oversized),
    ]) {
      expect(fn).toThrow(VellumError);
      try {
        fn();
      } catch (err) {
        expect(err).toBeInstanceOf(VellumError);
        expect((err as VellumError).code).toBe("PDF_DATA_LIMIT_EXCEEDED");
      }
    }
  });
});

describe("#4142 PDF generation with a supplied font", () => {
  const ttfFontBytes = buildKoreanTestFont();
  const formats = [
    ["Markdown", createPdfFromMarkdown, "한𠀀글", "한글"],
    ["HTML", createPdfFromHtml, "<p>한𠀀글</p>", "<p>한글</p>"],
    ["CSV", createPdfFromCsv, "한𠀀글", "한글"],
  ] as const;

  it.each(formats)("%s rejects missing glyphs unless permitted", (_, convert, source) => {
    expect(() => convert(source, { ttfFontBytes })).toThrow(
      expect.objectContaining({ code: "RENDER_FAILED", details: { missingGlyphCount: 1 } }),
    );
    expect(() => convert(source, { ttfFontBytes, allowAsciiFallback: true })).toThrow(VellumError);
    const fallback = convert(source, { ttfFontBytes, allowMissingGlyphFallback: true });
    expect(decodeRawLatin1(fallback)).toMatch(/^%PDF-/);
  });

  it.skipIf(!hasPdfiumWasm).each(formats)(
    "%s extracts supported characters unchanged",
    async (_, convert, _missing, source) => {
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      expect(extractPdfText(pdfium, convert(source, { ttfFontBytes })).trim()).toBe("한글");
    },
  );
});
