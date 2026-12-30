import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

test("HTML-to-PDF applies list start, item value, and reversed numbering (#4161)", async ({
  page,
}) => {
  await page.goto("/");
  const html =
    '<h1>Numbered topics</h1><ol start="3" data-start="9" reversed><li>First topic</li><li value="8">Second topic</li><li>Third topic</li></ol>';
  const bytes = await page.evaluate(
    async ({ url, html }) => {
      const { createPdfFromHtml }: typeof import("../../packages/core/src/index.js") = await import(
        url
      );
      return Array.from(createPdfFromHtml(html));
    },
    { url: apiUrl, html },
  );
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "numbering.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();
  const text = viewer.locator(".page-slot .text-layer").first();
  await expect(text).toContainText("3. First topic");
  await expect(text).toContainText("8. Second topic");
  await expect(text).toContainText("7. Third topic");
});
