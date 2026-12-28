import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a child table style can clear its parent's fill #3435", async ({ page: p }) => {
  const style = (id: string, fill: string, basedOn = "") =>
    `<w:style w:type="table" w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}<w:tblPr><w:shd w:val="clear" w:fill="${fill}"/></w:tblPr></w:style>`;
  const table = (id: string) =>
    `<w:tbl><w:tblPr><w:tblStyle w:val="${id}"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>MMMM</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const canvas = await openDocx(
    p,
    `${table("A")}<w:p/>${table("B")}`,
    style("A", "FF0000") + style("B", "auto", "A"),
  );
  const red = async (y: number, height: number) =>
    (await countColors(canvas, { x: 120, y, width: 60, height })).red;
  // The parent's table first: its fill is there.
  await expect.poll(() => red(56, 10)).toBeGreaterThan(100);
  expect(await red(84, 30)).toBe(0);
});
