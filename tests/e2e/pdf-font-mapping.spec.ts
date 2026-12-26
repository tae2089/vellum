import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildKoreanTestFont } from "./korean-font-fixture";
import { mappingPdf } from "./pdf-font-mapping-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

function inputs(invalid = false) {
  return {
    apiUrl,
    source: Array.from(mappingPdf(invalid)),
    font: Array.from(buildKoreanTestFont()),
  };
}

for (const operation of ["embedUnembeddedFonts", "convertToPdfA2b"] as const) {
  test(`${operation} preserves Identity-H bfchar and bfrange glyphs in PDFium (#1323)`, async ({
    page,
  }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, source, font, operation }) => {
        const {
          PdfWorkerClient,
          embedUnembeddedFonts,
          convertToPdfA2b,
        }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const bytes = new Uint8Array(source);
        const fontBytes = new Uint8Array(font);
        const output =
          operation === "embedUnembeddedFonts"
            ? embedUnembeddedFonts(bytes, fontBytes)
            : convertToPdfA2b(bytes, { embedFontBytes: fontBytes, language: "ko-KR" });
        const pdf = new TextDecoder("latin1").decode(output.bytes);
        const worker = new PdfWorkerClient();
        try {
          await worker.init(new URL("/vellum-assets/wasm", location.href).href);
          const { pages } = await worker.open(output.bytes, "hangul.pdf");
          const { fullText } = await worker.getPageText(0);
          const { width, height } = pages[0];
          const rgba = await worker.render(0, width, height, 0);
          const ink = (left: number, top: number, w: number, h: number) => {
            let dark = 0;
            for (let y = top; y < top + h; y++) {
              for (let x = left; x < left + w; x++) {
                const i = 4 * (y * width + x);
                if (rgba[i] < 120 && rgba[i + 3] > 200) dark++;
              }
            }
            return dark;
          };
          // The custom outlines have different horizontal strokes. Verify the two
          // shapes as well as the ink count so swapped outlines or boxes cannot pass.
          const glyph = (left: number) => ({
            pixels: ink(left, 100, 120, 132),
            hieuh: ink(left + 34, 137, 5, 5),
            eu: ink(left + 72, 163, 5, 5),
          });
          return {
            embedded:
              "embeddedCount" in output ? output.embeddedCount : output.embeddedFallbackFontCount,
            pdfa: "part" in output ? [output.part, output.conformance, output.language] : null,
            fontFile: /\/FontFile2\s+\d+\s+0\s+R/.test(pdf),
            glyphMap: /\/CIDToGIDMap\s+\d+\s+0\s+R/.test(pdf),
            unchanged: bytes.length === source.length && bytes.every((v, i) => v === source[i]),
            size: [pages.length, width, height],
            fullText,
            han: glyph(180),
            geul: glyph(300),
          };
        } finally {
          worker.dispose();
        }
      },
      { ...inputs(), operation },
    );
    expect(result.embedded).toBe(1);
    expect(result.pdfa).toEqual(operation === "convertToPdfA2b" ? ["2", "B", "ko-KR"] : null);
    expect(result.fontFile).toBe(true);
    expect(result.glyphMap).toBe(true);
    expect(result.unchanged).toBe(true);
    expect(result.size).toEqual([1, 600, 320]);
    expect(result.fullText).toBe("한글");
    expect(result.han.pixels).toBeGreaterThan(1100);
    expect(result.geul.pixels).toBeGreaterThan(1100);
    expect(result.han.hieuh).toBeGreaterThan(19);
    expect(result.han.eu).toBe(0);
    expect(result.geul.hieuh).toBe(0);
    expect(result.geul.eu).toBeGreaterThan(19);
  });
}

test("both font APIs reject CID 65536 without changing the source PDF or font (#1323)", async ({
  page,
}) => {
  await page.goto("/");
  const { results, messages } = await page.evaluate(async ({ apiUrl, source, font }) => {
    const {
      VellumError,
      getMessages,
      formatErrorMessage,
      embedUnembeddedFonts,
      convertToPdfA2b,
    }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
    const operations = {
      embedUnembeddedFonts,
      convertToPdfA2b: (bytes: Uint8Array, embedFontBytes: Uint8Array) =>
        convertToPdfA2b(bytes, { embedFontBytes }),
    };
    const results = Object.entries(operations).map(([name, apply]) => {
      const bytes = new Uint8Array(source);
      const fontBytes = new Uint8Array(font);
      try {
        apply(bytes, fontBytes);
        throw new Error(`Expected ${name} to reject CID 65536`);
      } catch (error) {
        if (!(error instanceof VellumError)) throw error;
        return {
          name,
          code: error.code,
          ko: formatErrorMessage(error.code, "ko"),
          en: formatErrorMessage(error.code, "en"),
          pdfUnchanged: bytes.length === source.length && bytes.every((v, i) => v === source[i]),
          fontUnchanged:
            fontBytes.length === font.length && fontBytes.every((v, i) => v === font[i]),
        };
      }
    });
    return {
      results,
      messages: {
        ko: getMessages("ko").errors.PDF_FONT_MAPPING_LIMIT_EXCEEDED,
        en: getMessages("en").errors.PDF_FONT_MAPPING_LIMIT_EXCEEDED,
      },
    };
  }, inputs(true));
  expect(messages.ko).toMatch(/[가-힣]/);
  expect(messages.en).toMatch(/[A-Za-z]/);
  expect(messages.en).not.toBe(messages.ko);
  expect(results).toEqual(
    ["embedUnembeddedFonts", "convertToPdfA2b"].map((name) => ({
      name,
      code: "PDF_FONT_MAPPING_LIMIT_EXCEEDED",
      ...messages,
      pdfUnchanged: true,
      fontUnchanged: true,
    })),
  );
});
