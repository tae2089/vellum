import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, table } from "./docx-table-fixture";

test("DOCX percentage table width expands proportional grid columns #2418", async ({
  page: p,
}, info) => {
  const row = `<w:tr>${cell("Short")}${cell("Long")}</w:tr>`;
  const expected = await (await openTable(p, table(row, "", [2435, 7305]))).screenshot();
  const actual = await (
    await openTable(p, table(row, '<w:tblW w:w="5000" w:type="pct"/>', [500, 1500]))
  ).screenshot();
  await captureTable(p, info, 2418);
  expect(actual.equals(expected)).toBe(true);
});
