import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

test("HTML-to-PDF decodes uppercase and lowercase hexadecimal references (#4162)", async ({
  page,
}) => {
  await page.goto("/");
  const bytes = await page.evaluate(async (url) => {
    const { createPdfFromHtml }: typeof import("../../packages/core/src/index.js") = await import(
      url
    );
    return Array.from(createPdfFromHtml("<h1>Reference comparison</h1><p>&#X41; &#x41;</p>"));
  }, apiUrl);
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "references.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();
  await expect(viewer.locator(".page-slot .text-layer").first()).toContainText("A A");
});
