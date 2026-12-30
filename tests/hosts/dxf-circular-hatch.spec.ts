import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { RenderOptions, VellumEngine } from "../../packages/core/src/index.js";
import { makeCircularHatchDxf } from "../fixtures/dxf-circular-hatch-fixture.js";

type Viewer = HTMLElement & { getEngine(): VellumEngine };

test("#4224 draws a finely sampled circular hatch and reports the segment cap", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const modulePath = `/@fs/${resolve("packages/core/dist/adapters/dxf-adapter.js")}`;
  await viewer.evaluate(async (element: Viewer, url) => {
    const { DxfCadDocumentAdapter } = (await import(
      url
    )) as typeof import("../../packages/core/src/adapters/dxf-adapter.js");
    class ObservedDxf extends DxfCadDocumentAdapter {
      override async renderPage(index: number, canvas: HTMLCanvasElement, options: RenderOptions) {
        await super.renderPage(index, canvas, options);
        const hatch = this.getVisibleEntities().find((item) => item.kind === "hatch");
        canvas.dataset.hatchPoints = String(hatch?.loops[0]?.length ?? 0);
      }
    }
    element.getEngine().registerAdapter(new ObservedDxf());
  }, modulePath);
  await viewer.locator("#file-picker").setInputFiles({
    name: "circular-hatch.dxf",
    mimeType: "image/vnd.dxf",
    buffer: Buffer.from(makeCircularHatchDxf(1_000, 360, true, true)),
  });
  const canvas = viewer.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-hatch-points", "49");
  const warning = viewer.getByTestId("document-warnings-banner");
  await warning.getByTestId("document-warnings-toggle").click();
  await expect(warning).toContainText("DXF hatch arc segment limit (48) reached.");
});
