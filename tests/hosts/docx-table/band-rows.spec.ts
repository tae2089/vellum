import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { fillRows } from "./fill-rows";

const styles =
  '<w:style w:type="table" w:styleId="Banded"><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="0000FF"/></w:tcPr></w:tblStylePr><w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:fill="00FF00"/></w:tcPr></w:tblStylePr></w:style>';

test("DOCX band1Horz shades every other body row #2486", async ({ page: p }, info) => {
  const banded = (firstRow: number) =>
    table(
      `<w:tr>${cell("row")}${cell("row")}</w:tr>`.repeat(5),
      `<w:tblStyle w:val="Banded"/><w:tblLook w:firstRow="${firstRow}" w:noHBand="0"/>`,
    );
  const canvas = await openDocx(p, `${banded(1)}<w:p/>${banded(0)}`, styles);
  await captureTable(p, info, 2486);
  expect(await fillRows(canvas, 100)).toEqual([
    "blue",
    "green",
    "green",
    "green",
    "green",
    "green",
  ]);
});
