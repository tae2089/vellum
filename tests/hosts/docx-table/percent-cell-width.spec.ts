import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX percent cell widths share the table unevenly #3444", async ({ page: p }) => {
  const cell = (pct: number, fill: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="${pct}" w:type="pct"/><w:shd w:fill="${fill}"/></w:tcPr><w:p/></w:tc>`;
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="100"/><w:gridCol w:w="100"/></w:tblGrid><w:tr>${cell(1000, "FF0000")}${cell(4000, "0000FF")}</w:tr></w:tbl>`,
  );
  const at = async (x: number) => countColors(canvas, { x, y: 56, width: 20, height: 8 });
  await expect.poll(async () => (await at(60)).red).toBeGreaterThan(50);
  // A fifth of the 487pt text width ends near x=151; the middle is the second cell.
  expect((await at(200)).blue).toBeGreaterThan(50);
  expect((await at(200)).red).toBe(0);
});
