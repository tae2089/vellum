import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const manifest = {
  fontList: [
    { id: "WebOnly", file: "web.WOFF2#Regular" },
    { id: "OpenType", file: "open.OTF#Face" },
    { id: "TrueType", file: "true.TTF?v=2#Face" },
    { id: "Override", file: "override.WOFF2?v=3#Face", format: "opentype" },
  ],
};

test("web and PDFium loaders infer the same formats from font URL paths #4220", async ({
  page,
}) => {
  const collected = new Set<string>();
  await page.route(/\/issue-4220-(?:web|pdf)\//, (route) => {
    const url = new URL(route.request().url());
    collected.add(url.pathname + url.search);
    if (url.pathname.endsWith("/fonts.json")) return route.fulfill({ json: manifest });
    return route.fulfill({ body: Buffer.from([1, 2, 3, 4]) });
  });
  await page.goto("/");
  const types = await page.evaluate(
    async ({ url, families }) => {
      const { PdfWorkerClient, WebFontLoader }: typeof import("../../packages/core/src/index.js") =
        await import(url);
      const loader = new WebFontLoader();
      const result = await loader.loadFontsForDocument(families, "/issue-4220-web");
      const pdf = new PdfWorkerClient();
      try {
        await pdf.init(
          new URL("/vellum-assets/wasm", location.href).href,
          undefined,
          undefined,
          new URL("/issue-4220-pdf", location.href).href,
        );
        return result.loadedAssets.map(({ format, mimeType }) => [format, mimeType]);
      } finally {
        pdf.dispose();
        result.release?.();
        loader.reset();
      }
    },
    { url: apiUrl, families: manifest.fontList.map(({ id }) => id) },
  );
  expect(types).toEqual([
    ["woff2", "font/woff2"],
    ["opentype", "font/otf"],
    ["truetype", "font/ttf"],
    ["opentype", "font/otf"],
  ]);
  expect([...collected].sort()).toEqual([
    "/issue-4220-pdf/fonts.json",
    "/issue-4220-pdf/open.OTF",
    "/issue-4220-pdf/override.WOFF2?v=3",
    "/issue-4220-pdf/true.TTF?v=2",
    "/issue-4220-web/fonts.json",
    "/issue-4220-web/open.OTF",
    "/issue-4220-web/override.WOFF2?v=3",
    "/issue-4220-web/true.TTF?v=2",
    "/issue-4220-web/web.WOFF2",
  ]);
});
