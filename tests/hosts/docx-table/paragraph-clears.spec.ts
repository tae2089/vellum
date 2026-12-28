import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

const styles =
  '<w:style w:type="paragraph" w:styleId="B"><w:pPr><w:pBdr><w:top w:val="single" w:sz="24" w:color="FF0000"/></w:pBdr><w:shd w:val="clear" w:fill="0000FF"/></w:pPr></w:style>';
const para = (extra: string) =>
  `<w:p><w:pPr><w:pStyle w:val="B"/>${extra}<w:spacing w:after="400"/></w:pPr><w:r><w:t>MMMM</w:t></w:r></w:p>`;

test("DOCX nil border and auto fill clear the paragraph style #2770", async ({ page: p }, info) => {
  const canvas = await openDocx(
    p,
    para("") +
      "<w:p/>" +
      para('<w:pBdr><w:top w:val="nil"/></w:pBdr><w:shd w:val="clear" w:fill="auto"/>'),
    styles,
  );
  await captureTable(p, info, 2770);
  const styled = await countColors(canvas, { x: 40, y: 44, width: 500, height: 28 });
  expect(styled.blue).toBeGreaterThan(1000);
  expect(styled.red).toBeGreaterThan(100);
  const cleared = await countColors(canvas, { x: 40, y: 98, width: 500, height: 45 });
  expect([cleared.blue, cleared.red]).toEqual([0, 0]);
  expect(cleared.dark).toBeGreaterThan(20);
});
