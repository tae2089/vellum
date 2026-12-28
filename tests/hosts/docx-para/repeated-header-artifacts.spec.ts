import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";

test("DOCX repeated table header has a working link without extra search hits #2943", async ({
  page,
}, info) => {
  const start =
    '<w:p><w:bookmarkStart w:id="1" w:name="top"/><w:r><w:t>Start of document</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
  const header =
    '<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:hyperlink w:anchor="top"><w:r><w:t>Back to start</w:t></w:r></w:hyperlink></w:p></w:tc></w:tr>';
  const rows = `<w:tr>${cell("Body row")}</w:tr>`.repeat(23);
  const section =
    '<w:sectPr><w:pgSz w:w="9000" w:h="7000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr>';
  await openTable(page, start + table(header + rows, "", [4000]) + section);
  await page.locator('[data-action="toggle-search"]').click();
  await page.locator(".search-input").fill("Back to start");
  await page.getByRole("search").getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(".search-count")).toContainText("1 / 1");
  await button(page, "Page 2").click();
  const link = page
    .locator('.page-slot[data-page="1"] .link-layer')
    .getByRole("button", { name: "Go to page 1" });
  await expect(link).toBeVisible();
  await captureTable(page, info, 2943);
  await link.click();
  await expect(page.locator(".page-input, input[type=number]").first()).toHaveValue("1");
});
