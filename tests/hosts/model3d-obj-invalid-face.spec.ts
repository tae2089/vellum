import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader";

async function openStreamedObj(page: Page, statements: string[]) {
  const model = [`#${" ".repeat(LOCAL_CHUNK_STREAM_THRESHOLD_BYTES)}`, ...statements].join("\n");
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
        const mesh = this.getMesh();
        args[1].dataset.objFaces = JSON.stringify(mesh?.faces);
        args[1].dataset.objVertices = JSON.stringify(mesh?.vertices);
      }
    }
    const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    engine.registerAdapter(new ObservedObjAdapter());
  }, `/@fs/${modulePath}`);
  await page.locator("#file-picker").setInputFiles({
    name: "streamed.obj",
    mimeType: "model/obj",
    buffer: Buffer.from(model),
  });

  const canvas = page.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  return canvas;
}

for (const [invalid, issue] of [
  ["99", 4285],
  ["3junk", 4286],
  ["3.5", 4286],
] as const) {
  test(`a streamed OBJ viewer drops the face containing ${invalid} #${issue}`, async ({ page }) => {
    const canvas = await openStreamedObj(page, [
      "v -2 -1 0",
      "v 2 -1 0",
      "v 2 1 0",
      "v -2 1 0",
      "f 1 2 3",
      `f 1 2 ${invalid} 4`,
    ]);
    await expect(canvas).toHaveAttribute("data-obj-faces", "[[0,1,2]]");
  });
}

test("a streamed OBJ viewer preserves references around malformed vertices #4287", async ({
  page,
}) => {
  const canvas = await openStreamedObj(page, [
    "v 0 0 0",
    "v 2 0 0",
    "v 1 1oops 0",
    "v 1 1",
    "v 0 2 0",
    "v 2 2 0",
    "f 1 2 3 4",
    "f 1 2 5",
    "f -6 -2 -1",
  ]);
  await expect(canvas).toHaveAttribute("data-obj-faces", "[[0,1,2],[0,2,3]]");
  await expect(canvas).toHaveAttribute("data-obj-vertices", "[[0,0,0],[2,0,0],[0,2,0],[2,2,0]]");
});

test("a streamed OBJ viewer preserves the notch in a concave face #4114", async ({ page }) => {
  const canvas = await openStreamedObj(page, [
    "v 0 0 0",
    "v 3 0 0",
    "v 3 3 0",
    "v 2 1 0",
    "v 0 3 0",
    "f 1 2 3 4 5",
  ]);
  await expect(canvas).toHaveAttribute("data-obj-faces", "[[1,2,3],[0,1,3],[0,3,4]]");
});

test("a streamed OBJ viewer joins continued vertices and faces with tab separators #4115", async ({
  page,
}) => {
  const canvas = await openStreamedObj(page, [
    "v\t0 0 \\",
    "\t0",
    "v\t3 0 0",
    "v 3\t3 0",
    "v 2 1\t0",
    "v\t0 3 0",
    "f\t1 2 \\",
    "\t3 4 \\",
    "\t5",
  ]);
  await expect(canvas).toHaveAttribute(
    "data-obj-vertices",
    "[[0,0,0],[3,0,0],[3,3,0],[2,1,0],[0,3,0]]",
  );
  await expect(canvas).toHaveAttribute("data-obj-faces", "[[1,2,3],[0,1,3],[0,3,4]]");
});

test("a streamed OBJ viewer ignores vertex indices inside a face's inline comment #4116", async ({
  page,
}) => {
  const canvas = await openStreamedObj(page, [
    "v 0 0 0",
    "v 3 0 0",
    "v 3 3 0",
    "v 2 1 0",
    "v 0 3 0",
    "f 1 2 3 # 4 5",
  ]);
  await expect(canvas).toHaveAttribute("data-obj-faces", "[[0,1,2]]");
});
