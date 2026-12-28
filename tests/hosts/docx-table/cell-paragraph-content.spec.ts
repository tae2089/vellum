import { expect, test } from "@playwright/test";
import { table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";

test("DOCX table cells compute fields and keep omitted-content notes #3422", async ({
  page: p,
}) => {
  const xml =
    '<w:p><w:r><w:t xml:space="preserve">쪽 </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>987</w:t></w:r></w:fldSimple></w:p><w:p><w:subDoc/></w:p>';
  await openDocx(p, table(`<w:tr><w:tc>${xml}</w:tc></w:tr>`, "", [6000]));
  await button(p, "Search").click();
  const find = async (value: string) => {
    await p.locator(".search-input").fill(value);
    await p.keyboard.press("Enter");
  };
  await find("subdocument");
  await expect(p.locator(".search-hit").first()).toBeVisible();
  await find("987");
  await expect(p.locator(".search-hit")).toHaveCount(0);
});
