import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader";

for (const [invalid, issue] of [
  ["99", 4285],
  ["3junk", 4286],
  ["3.5", 4286],
] as const) {
  test(`a streamed OBJ viewer drops the face containing ${invalid} #${issue}`, async ({ page }) => {
    const model = [
      "v -2 -1 0",
      "v 2 -1 0",
      "v 2 1 0",
      "v -2 1 0",
      "#",
      " ".repeat(LOCAL_CHUNK_STREAM_THRESHOLD_BYTES),
      "f 1 2 3",
      `f 1 2 ${invalid} 4`,
    ].join("\n");

    await page.goto("/");
    const modulePath = path.resolve("packages/core/dist/index.js");
    await page.locator("vellum-viewer").evaluate(async (viewer, url) => {
      const { Model3dDocumentAdapter } = (await import(
        url
      )) as typeof import("../../packages/core/src/index");
      class ObservedObjAdapter extends Model3dDocumentAdapter {
        override async renderPage(
          ...args: Parameters<InstanceType<typeof Model3dDocumentAdapter>["renderPage"]>
        ) {
          await super.renderPage(...args);
          args[1].dataset.objFaces = JSON.stringify(this.getMesh()?.faces);
        }
      }
      const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
      engine.registerAdapter(new ObservedObjAdapter());
    }, `/@fs/${modulePath}`);
    await page.locator("#file-picker").setInputFiles({
      name: "invalid-face.obj",
      mimeType: "model/obj",
      buffer: Buffer.from(model),
    });

    const canvas = page.locator(".viewport canvas").first();
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute("data-obj-faces", "[[0,1,2]]");
  });
}
