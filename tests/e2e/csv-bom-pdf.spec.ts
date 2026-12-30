import path from "node:path";
import { expect, test } from "@playwright/test";
import type { EngineOptions, LoadedDocumentSource } from "../../packages/core/src/index.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

test("opens a PDF converted from a quoted CSV with a UTF-8 BOM #4160", async ({ page }) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await viewer.evaluate(async (element: VellumViewerElement, url) => {
    const {
      createPdfFromCsv,
      PdfWasmDocumentAdapter,
    }: typeof import("../../packages/core/src/index.js") = await import(url);
    // Exercise CSV conversion as an SDK integration backed by the actual PDF adapter.
    class CsvPdfAdapter extends PdfWasmDocumentAdapter {
      override canHandle(mimeType: string) {
        return mimeType === "text/csv";
      }

      override async load(source: LoadedDocumentSource, options: EngineOptions) {
        const csv = new TextDecoder("utf-8", { ignoreBOM: true }).decode(source.bytes);
        const bytes = createPdfFromCsv(csv, { title: "City register" });
        return super.load({ bytes, mimeType: "application/pdf", fileName: "cities.pdf" }, options);
      }
    }
    element.getEngine().registerAdapter(new CsvPdfAdapter());
  }, apiUrl);
  await viewer.locator("#file-picker").setInputFiles({
    name: "cities.csv",
    mimeType: "text/csv",
    buffer: Buffer.from('\uFEFF"ID","City"\r\n"1","Seoul"\r\n"2","Busan"', "utf8"),
  });
  await expect(viewer.locator(".page-slot canvas").first()).toBeVisible();
  const text = viewer.locator(".page-slot .text-layer").first();
  await expect(text).toContainText("City register");
  await expect(text).toContainText(/ID\s*\|\s*City/);
  await expect(text).toContainText(/1\s*\|\s*Seoul/);
});
