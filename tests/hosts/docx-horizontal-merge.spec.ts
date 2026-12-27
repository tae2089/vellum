import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, table } from "./docx-table-fixture";

test("DOCX hMerge paints one cell and omits continuation text #2417", async ({ page: p }, info) => {
  const render = async (cells: string) => {
    const row = `<w:tr>${cells}${cell("End")}</w:tr>`;
    const guide = `<w:tr>${cell("A")}${cell("B")}${cell("C")}</w:tr>`;
    return (await openTable(p, table(row + guide, "", [2000, 2000, 2000]))).screenshot();
  };
  const expected = await render(cell("Merged", '<w:gridSpan w:val="2"/>'));
  const actual = await render(
    cell("Merged", '<w:hMerge w:val="restart"/>') + cell("Hidden", "<w:hMerge/>"),
  );
  await captureTable(p, info, 2417);
  expect(actual.equals(expected)).toBe(true);
});
