import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX cell paragraphs keep spacing, shading and borders #2597", async ({ page: p }, info) => {
  const boxed =
    '<w:tc><w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="24" w:color="FF0000"/></w:pBdr><w:shd w:val="clear" w:fill="00FF00"/><w:spacing w:before="400" w:after="400"/></w:pPr><w:r><w:t>boxed</w:t></w:r></w:p></w:tc>';
  const canvas = await openDocx(
    p,
    table(`<w:tr>${boxed}${cell("", '<w:shd w:fill="0000FF"/>')}</w:tr>`, "", [3000, 3000]),
  );
  await captureTable(p, info, 2597);
  // 20pt before and after an 11.5pt line: the row runs from 54pt to 106pt.
  const fill = await countColors(canvas, { x: 70, y: 75, width: 100, height: 9 });
  expect(fill.green).toBeGreaterThan(600);
  const above = await countColors(canvas, { x: 70, y: 57, width: 100, height: 12 });
  expect(above.green).toBe(0);
  const edge = await countColors(canvas, { x: 70, y: 83, width: 100, height: 8 });
  expect(edge.red).toBeGreaterThan(100);
  const row = await countColors(canvas, { x: 250, y: 90, width: 80, height: 14 });
  expect(row.blue).toBeGreaterThan(800);
});
