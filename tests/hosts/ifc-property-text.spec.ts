import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/index.js";

type Viewer = HTMLElement & { getEngine(): VellumEngine };

test("#4173 reads the nominal IFC value independently of the other property fields", async ({
  page,
}) => {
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
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPROPERTYSINGLEVALUE('IFCLABEL(fake)','IFCTEXT(other)',IFCLABEL('real'),$);",
    "#2=IFCPROPERTYSINGLEVALUE('Status','IFCLABEL(missing)',$,$);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
  await viewer.locator("#file-picker").setInputFiles({
    name: "property-values.ifc",
    mimeType: "model/ifc",
    buffer: Buffer.from(file),
  });
  await expect(viewer.locator(".viewport canvas").first()).toBeVisible();
  const text = await viewer.evaluate(async (element: Viewer) => {
    return (await element.getEngine().getPageText(0)).fullText;
  });
  expect(text.split("\n")).toEqual(["IFCLABEL(fake): real", "Status: "]);
});
