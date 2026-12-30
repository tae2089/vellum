import { expect, test } from "@playwright/test";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader";
import { installFormatAdapters } from "../e2e/partial-document-fixture";

test("a streamed IFC viewer draws the assigned conversion scale #4139", async ({ page }) => {
  const model = [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#14);",
    "#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
    "#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#10);",
    "#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);",
    "#14=IFCUNITASSIGNMENT((#13));",
    "#20=IFCCARTESIANPOINT((0.,0.,0.));",
    "#21=IFCCARTESIANPOINT((100.,0.,0.));",
    "#30=IFCWALL('w1',$,'West wall',$,$,#20,$,$);",
    "#31=IFCWALL('w2',$,'East wall',$,$,#21,$,$);",
    "/*",
    " ".repeat(LOCAL_CHUNK_STREAM_THRESHOLD_BYTES),
    "*/",
    "#13=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'FOOT',#11);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");

  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      original.call(this, text, x, y, maxWidth);
      if (text.endsWith(" scale")) this.canvas.dataset.ifcScale = text;
    };
  });
  await page.goto("/");
  await installFormatAdapters(page.locator("vellum-viewer"));
  await page.locator("#file-picker").setInputFiles({
    name: "streamed-units.ifc",
    mimeType: "model/ifc",
    buffer: Buffer.from(model),
  });

  const canvas = page.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-ifc-scale", "20 ft scale");
  await expect(page.getByTestId("document-warnings-banner")).toHaveCount(0);
});
