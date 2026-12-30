import path from "node:path";
import { expect, test } from "@playwright/test";
import { annotationPdf } from "../hosts/xlsx-cell/pdf-annot-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

test("OCR search in the viewer keeps only words intersecting the page #4120", async ({ page }) => {
  await page.goto("/");
  const bytes = await page.evaluate(
    async ({ url, source }) => {
      const {
        exportSearchablePdf,
        runDocumentOcr,
      }: typeof import("../../packages/core/src/index.js") = await import(url);
      const size = { width: 500, height: 600 };
      const [merged] = await runDocumentOcr(
        [
          {
            existing: {
              pageIndex: 0,
              pageWidth: size.width,
              pageHeight: size.height,
              fullText: "",
              spans: [],
            },
            input: {
              pageIndex: 0,
              pageWidth: size.width,
              pageHeight: size.height,
              imageData: new Uint8Array(),
            },
          },
        ],
        {
          id: "ocr-page-boundary-fixture",
          recognizePage: async () => ({
            pageIndex: 0,
            words: [
              { text: "Offpage", rect: { left: -0.3, top: 0.1, width: 0.2, height: 0.055 } },
              { text: "Edge", rect: { left: -0.1, top: 0.37, width: 0.2, height: 0.055 } },
            ],
          }),
        },
      );
      const words = merged.spans.map(({ text, rect }) => ({ text, rect }));
      const output = exportSearchablePdf(new Uint8Array(source), [{ pageIndex: 0, words }], [size]);
      return Array.from(output);
    },
    { url: apiUrl, source: Array.from(annotationPdf([])) },
  );
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "ocr-page-bounds.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();
  await viewer.locator('[data-action="toggle-search"]').click();
  const query = viewer.locator(".search-input");
  const search = viewer.locator(".search-bar").getByRole("button", { name: "Search", exact: true });
  const result = viewer.locator(".search-count");

  await query.fill("Offpage");
  await search.click();
  await expect(result).toHaveText("No results");

  await query.fill("Edge");
  await search.click();
  await expect(result).toHaveText("1 / 1");
  await expect(viewer.locator(".search-hit.active").first()).toBeVisible();
});
