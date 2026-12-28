import { expect, test } from "@playwright/test";
import { anchor, openFloats } from "./float-fixture";

test("#3425 DOCX link inside a text box can be pressed", async ({ page: p }) => {
  const box =
    '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:hyperlink r:id="web"><w:r><w:t>press here</w:t></w:r></w:hyperlink></w:p></w:txbxContent></wps:txbx></wps:wsp>';
  await openFloats(p, `<w:p>${anchor(box, {})}<w:r><w:t>body</w:t></w:r></w:p>`, {
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="web" Type="hyperlink" TargetMode="External" Target="https://example.com/"/></Relationships>',
  });
  await expect(p.locator('.page-slot[data-page="0"] .link-layer a')).toHaveAttribute(
    "href",
    "https://example.com/",
  );
});
