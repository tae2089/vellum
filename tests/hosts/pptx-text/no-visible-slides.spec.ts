import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { captureSlide } from "../pptx-table-fixture";

test("PPTX without a visible slide explains itself #2953", async ({ page: p }, info) => {
  const files = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": '<p:sld show="0"><p:cSld><p:spTree/></p:cSld></p:sld>',
  };
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "hidden.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, data]) => ({
          name,
          data: new TextEncoder().encode(data),
        })),
      ),
    ),
  });
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible();
  await p.getByTestId("document-warnings-toggle").click();
  await expect(banner).toContainText(/no visible pages|표시하거나 인쇄할 쪽이 없|쪽이 없/i);
  await captureSlide(p, info, 2953);
});
