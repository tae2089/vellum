import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/index.js";

type Viewer = HTMLElement & { getEngine(): VellumEngine };

for (const { title, fileName, warns } of [
  { title: "unsupported header code page", fileName: String.raw`\PA\abc`, warns: true },
  { title: "supported header escape", fileName: String.raw`\X2\00C4\X0\bc`, warns: false },
]) {
  test(`#4177 IFC viewer handles ${title}`, async ({ page }) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    const module = `/@fs/${resolve("packages/core/dist/adapters/extension-plugins.js")}`;
    await viewer.evaluate(async (element: Viewer, modulePath) => {
      const { IfcBimDocumentAdapter } = await import(modulePath);
      element.getEngine().registerAdapter(new IfcBimDocumentAdapter());
    }, module);
    const file = [
      "ISO-10303-21;",
      "HEADER;",
      `FILE_NAME('${fileName}');`,
      "FILE_SCHEMA(('IFC4'));",
      "ENDSEC;",
      "DATA;",
      "#1=IFCWALL('wall',$,'North wall',$,$,$,$,$);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");
    await viewer.locator("#file-picker").setInputFiles({
      name: "header-code-page.ifc",
      mimeType: "model/ifc",
      buffer: Buffer.from(file),
    });
    await expect(viewer.locator(".viewport canvas").first()).toBeVisible();
    const warnings = viewer.getByTestId("document-warnings-banner");
    if (warns) {
      await warnings.getByTestId("document-warnings-toggle").click();
      await expect(warnings.getByRole("listitem")).toHaveCount(1);
      await expect(warnings).toContainText("unsupported STEP code-page directives");
    } else {
      await expect(warnings).toHaveCount(0);
    }
  });
}
