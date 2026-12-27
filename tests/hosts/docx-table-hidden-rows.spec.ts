import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, table } from "./docx-table-fixture";

test("DOCX hidden and deleted table rows consume no space #2421", async ({ page: p }, info) => {
  const render = async (middle: string) => {
    const top = `<w:tr>${cell("A")}${cell("B")}</w:tr>`;
    const bottom = `<w:tr>${cell("C")}${cell("D")}</w:tr>`;
    return (await openTable(p, table(top + middle + bottom))).screenshot();
  };
  const expected = await render("");
  const hidden =
    "<w:tr><w:trPr><w:hidden/></w:trPr><w:tc><w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r></w:p></w:tc></w:tr>";
  const deleted =
    '<w:tr><w:trPr><w:del w:id="4"/></w:trPr><w:tc><w:p><w:del><w:r><w:delText>Removed</w:delText></w:r></w:del></w:p></w:tc></w:tr>';
  const actual = await render(hidden + deleted);
  await captureTable(p, info, 2421);
  expect(actual.equals(expected)).toBe(true);
});
