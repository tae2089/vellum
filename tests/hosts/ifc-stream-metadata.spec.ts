import { expect, test } from "@playwright/test";
import { LOCAL_CHUNK_STREAM_THRESHOLD_BYTES } from "../../packages/core/src/local-file-chunk-reader";
import { installFormatAdapters } from "../e2e/partial-document-fixture";

test("a streamed IFC viewer reports unsupported entities #4140", async ({ page }) => {
  const model = [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCWALL('w',$,'Wall',$,$,$,$,$);",
    "/*",
    " ".repeat(LOCAL_CHUNK_STREAM_THRESHOLD_BYTES),
    "*/",
    "#2=IFCROOF('r',$,'Roof',$,$,$,$,$);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");

  await page.goto("/");
  await installFormatAdapters(page.locator("vellum-viewer"));
  await page.locator("#file-picker").setInputFiles({
    name: "streamed-metadata.ifc",
    mimeType: "model/ifc",
    buffer: Buffer.from(model),
  });

  await expect(page.locator(".viewport canvas").first()).toBeVisible();
  await page.getByTestId("document-warnings-toggle").click();
  await expect(page.getByTestId("document-warnings-banner")).toContainText(
    "Unsupported IFC entity IFCROOF: 1",
  );
});
