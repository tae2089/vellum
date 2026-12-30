import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine";

const fixtures = [
  {
    name: "plan.dxf",
    mimeType: "application/dxf",
    lines: [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "LINE",
      "8",
      "PLAN",
      "10",
      "11",
      "20",
      "23",
      "11",
      "37",
      "21",
      "-5",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ],
  },
  {
    name: "triangle.obj",
    mimeType: "model/obj",
    lines: ["v 0 0 0", "v 2 0 0", "v 0 3 0", "f 1 2 3"],
  },
];

async function drawCad(page: Page, fixture: (typeof fixtures)[number], eol: string) {
  await page.goto("/");
  const modulePath = resolve("packages/core/dist/index.js");
  await page.locator("vellum-viewer").evaluate(async (viewer, url) => {
    const { DxfCadDocumentAdapter, Model3dDocumentAdapter } = (await import(
      url
    )) as typeof import("../../packages/core/src/index");
    const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    engine.registerAdapter(new DxfCadDocumentAdapter());
    engine.registerAdapter(new Model3dDocumentAdapter({ preferWorker: false }));
  }, `/@fs/${modulePath}`);
  await page.locator("#file-picker").setInputFiles({
    name: fixture.name,
    mimeType: fixture.mimeType,
    buffer: Buffer.from(fixture.lines.join(eol)),
  });
  const canvas = page.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate(
        (element: HTMLCanvasElement) => element.getContext("2d")?.getImageData(0, 0, 1, 1).data[3],
      ),
    )
    .toBe(255);
  return canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL());
}

for (const fixture of fixtures) {
  test(`draws CR-only ${fixture.name} like the LF drawing #4290`, async ({ page }) => {
    const withLf = await drawCad(page, fixture, "\n");
    const withCr = await drawCad(page, fixture, "\r");
    expect(withCr === withLf).toBe(true);
  });
}
