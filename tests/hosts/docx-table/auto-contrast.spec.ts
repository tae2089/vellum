import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX automatic text colour turns white on dark fills #2570", async ({ page: p }, info) => {
  const shaded =
    '<w:p><w:pPr><w:shd w:val="clear" w:fill="1F1F1F"/></w:pPr><w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>MMMM</w:t></w:r></w:p>';
  const canvas = await openDocx(
    p,
    shaded + table(`<w:tr>${cell("MMMM", '<w:shd w:fill="000000"/>')}</w:tr>`, "", [3000]),
  );
  await captureTable(p, info, 2570);
  // The paragraph starts at the 54pt margin; the one-row table follows it.
  for (const y of [55, 77]) {
    const found = await countColors(canvas, { x: 58, y, width: 40, height: 13 });
    expect(found.white).toBeGreaterThan(20);
  }
});
