import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";

test("#2595 DOCX text box text can be searched", async ({ page: p }, info) => {
  const shape =
    '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="2540000" cy="1270000"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>boxword yellow</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  await openTable(p, shape);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("boxword");
  await p.keyboard.press("Enter");
  await expect(p.locator('.page-slot[data-page="0"] .search-hit').first()).toBeVisible();
  await captureTable(p, info, 2595);
});
