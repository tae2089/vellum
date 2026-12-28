import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX a merge holding a nested table shares its height over its rows #3433", async ({
  page: p,
}) => {
  const tc = (body: string, props = "") => `<w:tc><w:tcPr>${props}</w:tcPr>${body}</w:tc>`;
  const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const tbl = (rows: string, widths: number[]) =>
    `<w:tbl><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows}</w:tbl>`;
  const nested = tbl(`<w:tr>${tc(text("n"))}</w:tr>`.repeat(6), [2000]);
  // The second row of the right column is filled: it starts right after a low first row.
  const rows = `<w:tr>${tc(`${nested}<w:p/>`, '<w:vMerge w:val="restart"/>')}${tc(text("r0"))}</w:tr><w:tr>${tc("<w:p/>", "<w:vMerge/>")}${tc(text("r1"), '<w:shd w:fill="FF0000"/>')}</w:tr>`;
  const canvas = await openDocx(p, tbl(rows, [3000, 3000]));
  const red = async (y: number) =>
    (await countColors(canvas, { x: 260, y, width: 40, height: 8 })).red;
  await expect.poll(() => red(76)).toBeGreaterThan(100);
});
