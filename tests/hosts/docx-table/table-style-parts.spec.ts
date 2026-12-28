import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { fillRows } from "./fill-rows";

const part = (type: string, fill: string) =>
  `<w:tblStylePr w:type="${type}"><w:tcPr><w:shd w:fill="${fill}"/></w:tcPr></w:tblStylePr>`;
const styles = `<w:style w:type="table" w:styleId="T">${part("lastRow", "FF0000")}${part("firstCol", "0000FF")}${part("lastCol", "00FF00")}${part("nwCell", "FFFF00")}</w:style>`;

test("DOCX table style colours the last row, edge columns and a corner #2487", async ({
  page: p,
}, info) => {
  const row = "<w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>";
  const canvas = await openDocx(
    p,
    table(
      row.repeat(3),
      '<w:tblStyle w:val="T"/><w:tblLook w:firstRow="1" w:lastRow="1" w:firstColumn="1" w:lastColumn="1"/>',
      [2000, 2000, 2000],
    ),
    styles,
  );
  await captureTable(p, info, 2487);
  // Columns are 100pt wide from x=54. Edge columns rank above the last row.
  expect(await fillRows(canvas, 104)).toEqual(["yellow", "blue", "blue"]);
  expect(await fillRows(canvas, 204)).toEqual(["red"]);
  expect(await fillRows(canvas, 304)).toEqual(["green", "green", "green"]);
});
