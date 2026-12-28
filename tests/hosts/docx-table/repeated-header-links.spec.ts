import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";

test("DOCX links in a repeated header row work on later pages #2943", async ({ page: p }, info) => {
  const header = `<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:hyperlink w:anchor="top"><w:r><w:t>headerlink</w:t></w:r></w:hyperlink></w:p></w:tc></w:tr>`;
  await openDocx(
    p,
    `<w:p><w:bookmarkStart w:id="1" w:name="top"/><w:bookmarkEnd w:id="1"/><w:r><w:t>start</w:t></w:r></w:p>${table(header + `<w:tr>${cell("row")}</w:tr>`.repeat(70), "", [3000])}`,
  );
  await button(p, "Page 2").click();
  const second = p.locator(".viewport .page, .viewport canvas").nth(1);
  await expect(second).toBeVisible();
  const links = p.locator(".link-layer a, .link-layer button");
  await expect.poll(() => links.count()).toBeGreaterThanOrEqual(2);
  await captureTable(p, info, 2943);
  await links.last().click();
  await expect(p.locator(".page-input, input[type=number]").first()).toHaveValue("1");
});
