import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { fillRows } from "./fill-rows";

const part = (type: string, fill: string) =>
  `<w:tblStylePr w:type="${type}"><w:tcPr><w:shd w:fill="${fill}"/></w:tcPr></w:tblStylePr>`;
const style = (id: string, size: string, first: string, second: string) =>
  `<w:style w:type="table" w:styleId="${id}"><w:tblPr><w:${size} w:val="2"/></w:tblPr>${part(first, "0000FF")}${part(second, "00FF00")}</w:style>`;

test("DOCX table style bands pairs of columns and rows in two colours #2893", async ({
  page: p,
}, info) => {
  const row = `<w:tr>${"<w:tc><w:p/></w:tc>".repeat(6)}</w:tr>`;
  const banded = (id: string, look: string) =>
    table(
      row.repeat(4),
      `<w:tblStyle w:val="${id}"/><w:tblLook ${look}/>`,
      Array.from({ length: 6 }, () => 1000),
    );
  const canvas = await openDocx(
    p,
    `${banded("Cols", 'w:noVBand="0"')}<w:p/>${banded("Rows", 'w:noHBand="0"')}`,
    style("Cols", "tblStyleColBandSize", "band1Vert", "band2Vert") +
      style("Rows", "tblStyleRowBandSize", "band1Horz", "band2Horz"),
  );
  await captureTable(p, info, 2893);
  // Columns are 50pt wide from x=54. A vertical scan sees the column band of the first
  // table (once per row) and then the two row bands (two rows each) of the second.
  const column = (name: string) => [name, name, name, name, "blue", "blue", "green", "green"];
  expect(await fillRows(canvas, 79)).toEqual(column("blue"));
  expect(await fillRows(canvas, 179)).toEqual(column("green"));
  expect(await fillRows(canvas, 279)).toEqual(column("blue"));
});
