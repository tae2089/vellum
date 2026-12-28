import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

const styles =
  '<w:style w:type="paragraph" w:styleId="L"><w:rPr><w:highlight w:val="yellow"/><w:color w:val="FF0000"/><w:bdr w:val="single" w:sz="12" w:color="0000FF"/><w:spacing w:val="200"/></w:rPr></w:style>';
const para = (rPr: string) =>
  `<w:p><w:pPr><w:pStyle w:val="L"/><w:spacing w:after="210"/></w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>MMMM</w:t></w:r></w:p>`;

test("DOCX none, auto and zero on a run clear the style formatting #2769", async ({
  page: p,
}, info) => {
  const canvas = await openDocx(
    p,
    para("") +
      para(
        '<w:highlight w:val="none"/><w:color w:val="auto"/><w:bdr w:val="nil"/><w:spacing w:val="0"/>',
      ),
    styles,
  );
  await captureTable(p, info, 2769);
  const line = (y: number) => countColors(canvas, { x: 40, y, width: 300, height: 16 });
  const loud = await line(54);
  expect(loud.yellow).toBeGreaterThan(200);
  expect(loud.red).toBeGreaterThan(20);
  const quiet = await line(76);
  expect([quiet.yellow, quiet.red, quiet.blue]).toEqual([0, 0, 0]);
  expect(quiet.dark).toBeGreaterThan(20);
});
