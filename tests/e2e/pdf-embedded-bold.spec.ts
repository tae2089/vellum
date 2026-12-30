import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildLatinTestFont } from "./korean-font-fixture";

const api = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const font = Array.from(buildLatinTestFont());

for (const format of ["Markdown", "HTML"] as const) {
  test(`${format} PDF retains bold runs and searchable text with an embedded TTF #4144`, async ({
    page,
  }) => {
    await page.goto("/");
    const report = await page.evaluate(
      async ({ api, font, format }) => {
        const {
          createPdfFromHtml,
          createPdfFromMarkdown,
          PdfWorkerClient,
        }: typeof import("../../packages/core/src/index.js") = await import(api);
        const worker = new PdfWorkerClient();
        const fontSize = 48;
        const marginPt = 54;
        const scale = 2;
        const fontOptions = { ttfFontBytes: new Uint8Array(font), fontSize, marginPt };
        const convert = format === "HTML" ? createPdfFromHtml : createPdfFromMarkdown;
        const bold = (before: string, middle: string, after: string) =>
          format === "HTML"
            ? `<p>${before}<strong>${middle}</strong>${after}</p>`
            : `${before}**${middle}**${after}`;

        const render = async (source: string) => {
          const { pages } = await worker.open(convert(source, fontOptions), "emphasis.pdf");
          const { width, height } = pages[0];
          const scaledWidth = width * scale;
          const rgba = await worker.render(0, scaledWidth, height * scale, 0);
          // Each of the synthetic font's Latin glyphs advances by 600 font units per em.
          const advance = fontSize * 0.6;
          const pixels = Array.from({ length: 3 }, (_, index) => {
            const left = Math.round((marginPt + index * advance) * scale);
            const right = Math.round((marginPt + (index + 1) * advance) * scale);
            let count = 0;
            for (let y = marginPt * scale; y < (marginPt + fontSize + 2) * scale; y++) {
              for (let x = left; x < right; x++) {
                const offset = 4 * (y * scaledWidth + x);
                if (rgba[offset] < 110 && rgba[offset + 3] > 200) count++;
              }
            }
            return count;
          });
          await worker.close();
          return pixels;
        };
        try {
          await worker.init(new URL("/vellum-assets/wasm", location.href).href);
          const control = await render("bbb");
          const emphasized = await render(bold("b", "b", "b"));
          await worker.open(convert(bold("A", "b", "c"), fontOptions), "extract.pdf");
          return { control, emphasized, text: (await worker.getPageText(0)).fullText };
        } finally {
          worker.dispose();
        }
      },
      { api, font, format },
    );
    expect(report.text).toBe("Abc");
    expect(report.control.every((count) => count > 0)).toBe(true);
    expect(report.emphasized[0]).toBe(report.control[0]);
    expect(report.emphasized[1]).toBeGreaterThan(report.control[1]);
    expect(report.emphasized[2]).toBe(report.control[2]);
  });
}
