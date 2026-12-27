import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, paragraph, table } from "./docx-table-fixture";

test("DOCX nested table retains distinct columns inside its parent cell #2420", async ({
  page: p,
}, info) => {
  const row =
    '<w:tr><w:trPr><w:trHeight w:val="1200"/></w:trPr>' +
    cell("Left", '<w:shd w:fill="FF0000"/>') +
    cell("Right", '<w:shd w:fill="0000FF"/>') +
    "</w:tr>";
  const nested = table(row, "", [2000, 2000]);
  const outer = table(
    `<w:tr><w:tc>${paragraph("Before")}${nested}${paragraph("After")}</w:tc></w:tr>`,
    "",
    [6000],
  );
  const canvas = await openTable(p, outer);
  await captureTable(p, info, 2420);
  const matches = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) return 0;
    const scale = c.width / 595;
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let count = 0;
    for (let y = 0; y < c.height; y++) {
      const sample = (x: number) => {
        const i = (y * c.width + Math.round(x * scale)) * 4;
        return data[i] - data[i + 2];
      };
      if (sample(130) > 200 && sample(230) < -200 && sample(300) === 0) count++;
    }
    return count / scale;
  });
  expect(matches).toBeGreaterThan(45);
});
