import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/index.js";

type Viewer = HTMLElement & { getEngine(): VellumEngine };

test("#4174 draws the declared IFC schema instead of a description substring", async ({ page }) => {
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    const labels = new Set<string>();
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      labels.add(text);
      return original.call(this, text, x, y, maxWidth);
    };
    Object.assign(window, { ifcHeaderLabels: labels });
  });
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const extensionModule = `/@fs/${resolve("packages/core/dist/adapters/extension-plugins.js")}`;
  await viewer.evaluate(async (element: Viewer, modulePath) => {
    const { IfcBimDocumentAdapter } = await import(modulePath);
    element.getEngine().registerAdapter(new IfcBimDocumentAdapter());
  }, extensionModule);
  const file = [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('a FILE_SCHEMA((oops));'),'2;1');",
    "FILE_NAME('structure.ifc');",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCWALL('wall',$,'North wall',$,$,$,$,$);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
  await viewer.locator("#file-picker").setInputFiles({
    name: "structure.ifc",
    mimeType: "model/ifc",
    buffer: Buffer.from(file),
  });
  await expect(viewer.locator(".viewport canvas").first()).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => [
        ...(window as unknown as { ifcHeaderLabels: Set<string> }).ifcHeaderLabels,
      ]),
    )
    .toContain("IFC4 · 1 BIM entities");
});
