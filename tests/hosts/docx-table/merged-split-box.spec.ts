import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a merge taller than a page keeps its box to the last row #3432", async ({ page: p }) => {
  const paragraph = "<w:p><w:r><w:t>a</w:t></w:r></w:p>";
  const tc = (text: string, props = "") => `<w:tc><w:tcPr>${props}</w:tcPr>${text}</w:tc>`;
  const restart = '<w:vMerge w:val="restart"/><w:shd w:fill="FFFF00"/>';
  const rest = `<w:tr>${tc("<w:p/>", "<w:vMerge/>")}${tc(paragraph)}</w:tr>`;
  const rows = `<w:tr>${tc(paragraph.repeat(60), restart)}${tc(paragraph)}</w:tr>${rest.repeat(12)}`;
  await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`,
  );
  await button(p, "Page 2").click();
  const canvas = p.locator(".viewport canvas").nth(1);
  // Yellow in the first column, both at the top and well below the merged cell's own text.
  const yellow = async (y: number) =>
    (await countColors(canvas, { x: 120, y, width: 60, height: 10 })).yellow;
  await expect.poll(() => yellow(60)).toBeGreaterThan(200);
  const below = await countColors(canvas, { x: 120, y: 290, width: 60, height: 100 });
  expect(below.yellow).toBeGreaterThan(200);
});
