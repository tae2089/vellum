import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { fillRows } from "./fill-rows";

const style = (id: string, body: string, basedOn = "") =>
  `<w:style w:type="table" w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}${body}</w:style>`;
const firstRow = (fill: string, rPr = "") =>
  `<w:tblStylePr w:type="firstRow">${rPr}<w:tcPr><w:shd w:fill="${fill}"/></w:tcPr></w:tblStylePr>`;
const red = ["top", "left", "bottom", "right", "insideH", "insideV"]
  .map((edge) => `<w:${edge} w:val="single" w:sz="24" w:color="FF0000"/>`)
  .join("");

test("DOCX table styles inherit borders and first row from basedOn #2784", async ({
  page: p,
}, info) => {
  const styles =
    style("T1", `<w:tblPr><w:tblBorders>${red}</w:tblBorders></w:tblPr>${firstRow("0000FF")}`) +
    style("T2", "", "T1") +
    style("T3", firstRow("FFFF00"), "T1");
  const styled = (id: string) =>
    table(
      `<w:tr>${cell("head")}${cell("head")}</w:tr><w:tr>${cell("body")}${cell("body")}</w:tr>`,
      `<w:tblStyle w:val="${id}"/><w:tblLook w:firstRow="1"/>`,
    );
  const canvas = await openDocx(p, ["T1", "T2", "T3"].map(styled).join("<w:p/>"), styles);
  await captureTable(p, info, 2784);
  // Each table: red top border, header fill, red inner border, red bottom border.
  const each = (head: string) => ["red", head, "red", "red"];
  expect(await fillRows(canvas, 100)).toEqual([
    ...each("blue"),
    ...each("blue"),
    ...each("yellow"),
  ]);
});
