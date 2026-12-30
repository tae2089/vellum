import path from "node:path";
import { expect, test } from "@playwright/test";
import type {
  EngineOptions,
  LoadedDocumentSource,
  PageTextContent,
  SearchOptions,
} from "../../packages/core/src/index.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

test("finds canonically equivalent merged OCR words in the viewer #4122", async ({ page }) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const image = await page.evaluate(async (url) => {
    const {
      ImageDocumentAdapter,
      runDocumentOcr,
      searchMergedPages,
    }: typeof import("../../packages/core/src/index.js") = await import(url);
    const canvas = document.createElement("canvas");
    canvas.width = 500;
    canvas.height = 600;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing 2D context for the scanned page fixture");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000";
    context.textBaseline = "top";
    context.font = "36px sans-serif";
    const words = ["café", "한글"].map((source, index) => {
      const text = source.normalize("NFD");
      const x = 90;
      const y = 180 + index * 120;
      context.fillText(text, x, y);
      return {
        text,
        rect: {
          left: x / canvas.width,
          top: y / canvas.height,
          width: context.measureText(text).width / canvas.width,
          height: 43 / canvas.height,
        },
      };
    });

    class OcrImageAdapter extends ImageDocumentAdapter {
      private pages: PageTextContent[] = [];

      override async load(source: LoadedDocumentSource, options: EngineOptions) {
        const info = await super.load(source, options);
        const existing = {
          pageIndex: 0,
          pageWidth: canvas.width,
          pageHeight: canvas.height,
          fullText: "",
          spans: [],
        };
        this.pages = await runDocumentOcr(
          [{ existing, input: { ...existing, imageData: source.bytes, mimeType: "image/png" } }],
          {
            id: "canonically-equivalent-ocr-fixture",
            recognizePage: async () => ({ pageIndex: 0, words }),
          },
        );
        return info;
      }

      async getPageText(pageIndex: number) {
        return this.pages[pageIndex];
      }

      async search(query: string, options?: SearchOptions) {
        return searchMergedPages(this.pages, query, options);
      }
    }

    const viewer = document.querySelector<VellumViewerElement>("vellum-viewer");
    if (!viewer) throw new Error("Missing document viewer");
    viewer.getEngine().registerAdapter(new OcrImageAdapter());
    return canvas.toDataURL("image/png").split(",")[1];
  }, apiUrl);

  await viewer.locator("#file-picker").setInputFiles({
    name: "ocr-unicode.png",
    mimeType: "image/png",
    buffer: Buffer.from(image, "base64"),
  });
  const canvas = viewer.locator(".page-slot canvas").first();
  await expect(canvas).toBeVisible();
  await viewer.locator('[data-action="toggle-search"]').click();
  const query = viewer.locator(".search-input");
  const search = viewer.locator(".search-bar").getByRole("button", { name: "Search", exact: true });
  const status = viewer.locator(".search-count");
  const hit = viewer.locator(".search-hit.active").first();
  let previousY = Number.NEGATIVE_INFINITY;
  for (const term of ["café", "한글"]) {
    await query.fill(term);
    await search.click();
    await expect(status).toHaveText("1 / 1");
    await expect(hit).toBeVisible();
    await expect
      .poll(async () => (await hit.boundingBox())?.y ?? Number.NEGATIVE_INFINITY)
      .toBeGreaterThan(previousY);
    const bounds = await hit.boundingBox();
    if (!bounds) throw new Error("Missing OCR search highlight");
    previousY = bounds.y;
  }
});
