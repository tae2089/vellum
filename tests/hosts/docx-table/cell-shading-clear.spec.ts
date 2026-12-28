import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { fillRows } from "./fill-rows";

test("DOCX cell with no fill stays white over the table style #2776", async ({ page: p }, info) => {
  const clear = '<w:shd w:val="clear" w:color="auto" w:fill="auto"/>';
  const canvas = await openDocx(
    p,
    table(
      `<w:tr>${cell("navy")}${cell("cleared", clear)}</w:tr>`,
      '<w:tblStyle w:val="T"/><w:tblLook w:firstRow="1"/>',
    ),
    '<w:style w:type="table" w:styleId="T"><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="0000FF"/></w:tcPr></w:tblStylePr></w:style>',
  );
  await captureTable(p, info, 2776);
  expect(await fillRows(canvas, 150)).toEqual(["blue"]);
  expect(await fillRows(canvas, 300)).toEqual([]);
});
