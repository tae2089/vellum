import { expect, test } from "@playwright/test";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader";
import { installFormatAdapters } from "../e2e/partial-document-fixture";

test("a streamed IFC viewer renders the wall after a STEP comment #4138", async ({ page }) => {
  const model = [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCWALL('w1',$,'West wall',$,$,$,$,$);",
    "/*",
    " ".repeat(LOCAL_CHUNK_STREAM_THRESHOLD_BYTES),
    "*/",
    "#2=IFCWALL('w2',$,'East wall',$,$,$,$,$);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");

  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      original.call(this, text, x, y, maxWidth);
      if (text.endsWith(" BIM entities")) {
        this.canvas.dataset.ifcSummary = text;
      }
    };
  });
  await page.goto("/");
  await installFormatAdapters(page.locator("vellum-viewer"));
  await page.locator("#file-picker").setInputFiles({
    name: "streamed-comments.ifc",
    mimeType: "model/ifc",
    buffer: Buffer.from(model),
  });
  const canvas = page.locator(".viewport canvas").first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-ifc-summary", "IFC4 · 2 BIM entities");
});
