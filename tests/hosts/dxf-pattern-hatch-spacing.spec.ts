import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine";
import { makePatternHatchDxf } from "../fixtures/dxf-pattern-hatch-fixture";

test("renders the interior pattern of a one-unit DXF hatch #4225", async ({ page }) => {
  await page.goto("/");
  const modulePath = path.resolve("packages/core/dist/adapters/dxf-adapter.js");
  await page.locator("vellum-viewer").evaluate(async (viewer, url) => {
    const { DxfCadDocumentAdapter } = (await import(
      url
    )) as typeof import("../../packages/core/src/adapters/dxf-adapter");
    class ObservedDxfAdapter extends DxfCadDocumentAdapter {
      override async renderPage(
        ...args: Parameters<InstanceType<typeof DxfCadDocumentAdapter>["renderPage"]>
      ) {
        await super.renderPage(...args);
        const lines = this.getVisibleEntities().filter((entity) => entity.kind === "line");
        args[1].dataset.hatchLines = String(lines.length);
      }
    }
    const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    engine.registerAdapter(new ObservedDxfAdapter());
  }, `/@fs/${modulePath}`);
  await page.locator("#file-picker").setInputFiles({
    name: "small-hatch.dxf",
    mimeType: "image/vnd.dxf",
    buffer: Buffer.from(makePatternHatchDxf(1)),
  });

  const canvas = page.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-hatch-lines", "3");
});
