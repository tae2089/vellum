import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildLatinTestFont } from "./korean-font-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const operations = [
  "optimizePdfBytes",
  "optimizePdfBytesAsync",
  "convertToPdfA2b",
  "convertToPdfA3b",
  "flattenPdfTransparency",
  "convertPdfColorSpace",
  "tagPdfForPdfUa",
  "embedUnembeddedFonts",
] as const;

for (const operation of operations) {
  test(`${operation} preserves compressed PDF pages and resources in PDFium (#1149)`, async ({
    page,
  }) => {
    const source = await readFile(path.resolve("tests/fixtures/rewrite-streams.pdf"));
    expect(source.toString("latin1")).toContain("/ObjStm");
    expect(source.toString("latin1")).toContain("/XRef");
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, operation, source, font }) => {
        const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const input = new Uint8Array(source);
        const optimize = { removeUnusedObjects: true, deduplicateStreams: true };
        const actions = {
          optimizePdfBytes: () => api.optimizePdfBytes(input, optimize),
          // Passing downsampleDpi selects the separate async optimizer path.
          optimizePdfBytesAsync: () =>
            api.optimizePdfBytesAsync(input, { ...optimize, downsampleDpi: 144 }),
          convertToPdfA2b: () => api.convertToPdfA2b(input, { language: "en-US" }),
          convertToPdfA3b: () => api.convertToPdfA3b(input, { language: "en-US" }),
          flattenPdfTransparency: () => api.flattenPdfTransparency(input),
          convertPdfColorSpace: () => api.convertPdfColorSpace(input, "grayscale"),
          tagPdfForPdfUa: () => ({
            bytes: api.tagPdfForPdfUa(input, { lang: "en-US", title: "Project review" }),
          }),
          embedUnembeddedFonts: () => api.embedUnembeddedFonts(input, new Uint8Array(font)),
        };

        const worker = new api.PdfWorkerClient();
        async function inspect(bytes: Uint8Array) {
          const { pages, pageCount } = await worker.open(bytes, "project.pdf");
          const rendered = [];
          for (const { pageIndex, width, height } of pages) {
            const { fullText } = await worker.getPageText(pageIndex);
            const pixels = await worker.render(pageIndex, width, height, 0);
            const offset = 4 * (20 * width + 20);
            const bar = Array.from(pixels.subarray(offset, offset + 3));
            rendered.push({
              width,
              height,
              text: fullText.replace(/\s+/g, " ").trim(),
              bar,
              pixels,
            });
          }
          await worker.close();
          return { pageCount, rendered };
        }

        try {
          await worker.init(new URL("/vellum-assets/wasm", location.href).href);
          const original = await inspect(input.slice());
          const output = await actions[operation]();
          const rewritten = await inspect(output.bytes);
          const report = api.validatePdfCompliance(output.bytes);
          return {
            unchanged: input.length === source.length && input.every((v, i) => v === source[i]),
            changed:
              output.bytes.length !== input.length || output.bytes.some((v, i) => v !== input[i]),
            originalCount: original.pageCount,
            pageCount: rewritten.pageCount,
            pages: rewritten.rendered.map(({ pixels, ...after }, index) => {
              const { pixels: reference, ...before } = original.rendered[index];
              const identical =
                reference.length === pixels.length && reference.every((v, i) => v === pixels[i]);
              return { before, after, identical };
            }),
            pdfa: [report.pdfaPart, report.pdfaConformance],
            tagged: report.isMarked && report.hasStructTreeRoot && report.hasDocumentLang,
            converted: "convertedOperatorCount" in output ? output.convertedOperatorCount : 0,
            embedded: "embeddedCount" in output ? output.embeddedCount : 0,
          };
        } finally {
          worker.dispose();
        }
      },
      { apiUrl, operation, source: Array.from(source), font: Array.from(buildLatinTestFont()) },
    );

    expect(result.unchanged).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.originalCount).toBe(2);
    expect(result.pageCount).toBe(2);
    expect(result.pages).toHaveLength(2);
    expect(result.pages[0].before.bar).not.toEqual(result.pages[1].before.bar);
    for (const [i, { before, after, identical }] of result.pages.entries()) {
      expect(before.text).toContain(["First edition", "Final review"][i]);
      expect(after.text).toBe(before.text);
      expect([after.width, after.height]).toEqual([540, 360]);
      expect(Math.max(...after.bar)).toBeLessThan(240);
      if (operation === "convertPdfColorSpace") {
        expect(result.converted).toBeGreaterThan(0);
        expect(after.bar).not.toEqual(before.bar);
        expect(after.bar).toEqual([after.bar[0], after.bar[0], after.bar[0]]);
      } else {
        expect(after.bar).toEqual(before.bar);
        // The supplied test font contains the page numbers and only a few Latin
        // letters. Matching all title glyph outlines requires the original font.
        if (operation !== "embedUnembeddedFonts") expect(identical).toBe(true);
      }
    }
    if (operation === "convertToPdfA2b") expect(result.pdfa).toEqual(["2", "B"]);
    if (operation === "convertToPdfA3b") expect(result.pdfa).toEqual(["3", "B"]);
    if (operation === "tagPdfForPdfUa") expect(result.tagged).toBe(true);
    if (operation === "embedUnembeddedFonts") expect(result.embedded).toBeGreaterThan(0);
  });
}
