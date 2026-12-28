import { expect, test } from "@playwright/test";
import { anchor, openFloats } from "./float-fixture";

test("#3718 DOCX bookmark link inside a text box", async ({ page: p }) => {
  const box =
    '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:hyperlink w:anchor="next"><w:r><w:t>go</w:t></w:r></w:hyperlink></w:p></w:txbxContent></wps:txbx></wps:wsp>';
  const target =
    '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="next"/><w:r><w:t>Destination</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
  await openFloats(p, `<w:p>${anchor(box, {})}<w:r><w:t>body</w:t></w:r></w:p>${target}`);
  await p.locator('button.pdf-link[data-dest-page="1"]').click();
  await expect(p.locator('.page-slot[data-page="1"] .text-layer')).toBeInViewport();
});
