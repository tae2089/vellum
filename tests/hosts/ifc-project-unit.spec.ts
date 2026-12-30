import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/index.js";

type Viewer = HTMLElement & { getEngine(): VellumEngine };

for (const { unitRef, resolved } of [
  { unitRef: "#99", resolved: false },
  { unitRef: "#3", resolved: true },
]) {
  test(`#4175 IFC project unit ${unitRef} controls the viewer scale bar`, async ({ page }) => {
    await page.addInitScript(() => {
      const original = CanvasRenderingContext2D.prototype.fillText;
      const labels = new Set<string>();
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        labels.add(text);
        return original.call(this, text, x, y, maxWidth);
      };
      Object.assign(window, { ifcLabels: labels });
    });
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    const module = `/@fs/${resolve("packages/core/dist/adapters/extension-plugins.js")}`;
    await viewer.evaluate(async (element: Viewer, modulePath) => {
      const { IfcBimDocumentAdapter } = await import(modulePath);
      element.getEngine().registerAdapter(new IfcBimDocumentAdapter());
    }, module);
    const file = [
      "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;",
      "#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
      "#3=IFCUNITASSIGNMENT((#2));",
      `#4=IFCPROJECT('g',$,'Example',$,$,$,$,$,${unitRef});`,
      "#20=IFCCARTESIANPOINT((0.,0.,0.));",
      "#21=IFCCARTESIANPOINT((100.,0.,0.));",
      "#30=IFCWALL('w1',$,'West wall',$,$,#20,$,$);",
      "#31=IFCWALL('w2',$,'East wall',$,$,#21,$,$);",
      "ENDSEC;END-ISO-10303-21;",
    ].join("\n");
    await viewer.locator("#file-picker").setInputFiles({
      name: "project-units.ifc",
      mimeType: "model/ifc",
      buffer: Buffer.from(file),
    });

    const readLabels = () =>
      page.evaluate(() => [...(window as unknown as { ifcLabels: Set<string> }).ifcLabels]);
    await expect.poll(readLabels).toContain("IFC4 · 3 BIM entities");
    const warning = viewer.getByTestId("document-warnings-banner");
    if (resolved) {
      expect(await readLabels()).toContain("20 mm scale");
      await expect(warning).toHaveCount(0);
    } else {
      expect((await readLabels()).filter((label) => label.endsWith(" scale"))).toEqual([]);
      await warning.getByTestId("document-warnings-toggle").click();
      await expect(warning).toContainText("The IFC length unit could not be determined");
    }
  });
}
