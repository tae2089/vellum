import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { RenderOptions, VellumEngine } from "../../packages/core/src/index.js";

type Viewer = HTMLElement & { getEngine(): VellumEngine };

test("#4118 renders ASCII STL with the first facet after a long whitespace record", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const modulePath = `/@fs/${resolve("packages/core/dist/adapters/model3d-adapter.js")}`;
  await viewer.evaluate(async (element: Viewer, url) => {
    const { Model3dDocumentAdapter } = (await import(
      url
    )) as typeof import("../../packages/core/src/adapters/model3d-adapter.js");
    class ObservedStl extends Model3dDocumentAdapter {
      async renderPage(pageIndex: number, canvas: HTMLCanvasElement, options: RenderOptions) {
        await super.renderPage(pageIndex, canvas, options);
        canvas.dataset.stlFaces = JSON.stringify(this.getMesh()?.faces);
      }
    }
    element.getEngine().registerAdapter(new ObservedStl({ preferWorker: true }));
  }, modulePath);
  const facet =
    "facet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid long\n";
  await viewer.locator("#file-picker").setInputFiles({
    name: "delayed-facet.stl",
    mimeType: "model/stl",
    buffer: Buffer.from(`solid long\n${" ".repeat(510)}${facet}`),
  });

  const canvas = viewer.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-stl-faces", "[[0,1,2]]");
  await expect(viewer.locator(".error-banner")).toHaveCount(0);
});
