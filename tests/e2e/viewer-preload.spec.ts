import path from "node:path";
import { expect, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

test("preloading requests the same four runtime files as a real PDF load (#1152)", async ({
  page,
  context,
}) => {
  const files = ["pdfium.mjs", "pdfium.wasm", "vellum_core.mjs", "vellum_core.wasm"];
  const requested: string[] = [];
  // Disable the HTTP cache so the Worker requests can be observed independently.
  await context.route("**/vellum-assets/wasm/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    if (name?.match(/^(pdfium|vellum_core)[.]/)) requested.push(name);
    await route.continue();
  });
  await page.goto("/");
  const modulePath = path.resolve("packages/core/dist/worker/preload.js");
  const result = await page.evaluate(
    async (url) => {
      const { preloadVellum } = await import(url);
      const [first, again] = await Promise.all([preloadVellum(), preloadVellum()]);
      return { files: first.prefetchedFiles.sort(), reuse: [first.cached, again.cached] };
    },
    `/@fs/${modulePath.replaceAll(path.sep, "/")}`,
  );
  expect(result).toEqual({ files, reuse: [false, true] });
  expect(requested.sort()).toEqual(files);
  requested.length = 0;
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, path.resolve("tests/fixtures/korean-sample.pdf"));
  await expect(viewer.locator(".text-layer").first()).toContainText("Vellum 한글 PDF");
  expect([...new Set(requested)].sort()).toEqual(files);
});
