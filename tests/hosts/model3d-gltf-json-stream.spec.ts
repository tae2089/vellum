import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader";
import { RANDOM_ACCESS_HEADER_BYTES } from "../../packages/core/src/random-access-source";
import { makeTriangleGltf } from "../fixtures/model3d-gltf-json-fixture";

test("a glTF JSON file opened from a random-access Blob renders its embedded triangle #4126", async ({
  page,
}) => {
  await page.goto("/");
  const modulePath = path.resolve("packages/core/dist/index.js");
  await page.locator("vellum-viewer").evaluate(async (viewer, url) => {
    const { Model3dDocumentAdapter } = (await import(
      url
    )) as typeof import("../../packages/core/src/index");
    class ObservedGltfAdapter extends Model3dDocumentAdapter {
      private sourceSizes: number[] = [];

      override async load(
        ...args: Parameters<InstanceType<typeof Model3dDocumentAdapter>["load"]>
      ) {
        const [source] = args;
        this.sourceSizes = [source.bytes.byteLength, source.randomAccess?.size ?? 0];
        return super.load(...args);
      }

      override async renderPage(
        ...args: Parameters<InstanceType<typeof Model3dDocumentAdapter>["renderPage"]>
      ) {
        await super.renderPage(...args);
        args[1].dataset.gltfSourceSizes = JSON.stringify(this.sourceSizes);
        args[1].dataset.gltfFaces = JSON.stringify(this.getMesh()?.faces);
      }
    }

    const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    engine.registerAdapter(new ObservedGltfAdapter());
  }, `/@fs/${modulePath}`);

  const buffer = Buffer.from(makeTriangleGltf(LOCAL_CHUNK_STREAM_THRESHOLD_BYTES));
  await page.locator("#file-picker").setInputFiles({
    name: "triangle.gltf",
    mimeType: "model/gltf+json",
    buffer,
  });

  const canvas = page.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute(
    "data-gltf-source-sizes",
    JSON.stringify([RANDOM_ACCESS_HEADER_BYTES, buffer.byteLength]),
  );
  await expect(canvas).toHaveAttribute("data-gltf-faces", "[[0,1,2]]");
});

test("the engine reports glTF JSON MIME for a file with an empty MIME #4127", async ({ page }) => {
  await page.goto("/");
  const modulePath = path.resolve("packages/core/dist/index.js");
  const mimeType = await page.locator("vellum-viewer").evaluate(
    async (viewer, { url, json, paddingBytes }) => {
      const { Model3dDocumentAdapter } = (await import(
        url
      )) as typeof import("../../packages/core/src/index");
      const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
      engine.registerAdapter(new Model3dDocumentAdapter());
      const file = new File([json, " ".repeat(paddingBytes)], "triangle.gltf");
      const doc = await engine.load(file);
      return doc.mimeType;
    },
    {
      url: `/@fs/${modulePath}`,
      json: makeTriangleGltf(),
      paddingBytes: LOCAL_CHUNK_STREAM_THRESHOLD_BYTES,
    },
  );
  expect(mimeType).toBe("model/gltf+json");
});
