import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, table } from "./docx-table-fixture";

test("DOCX crossed diagonal cell borders retain opposite slopes and colors #2419", async ({
  page: p,
}, info) => {
  const borders =
    '<w:tcBorders><w:tl2br w:val="single" w:sz="16" w:color="FF0000"/><w:tr2bl w:val="single" w:sz="16" w:color="0000FF"/></w:tcBorders>';
  const row = `<w:tr><w:trPr><w:trHeight w:val="2400"/></w:trPr>${cell("", borders)}</w:tr>`;
  const canvas = await openTable(p, table(row, "", [4000]));
  await captureTable(p, info, 2419);
  const pixels = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) return [];
    const scale = c.width / 595;
    return [
      [104, 84],
      [204, 144],
      [204, 84],
      [104, 144],
    ].map(([x, y]) => {
      const [r, , b] = ctx.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data;
      return r - b;
    });
  });
  expect(pixels).toHaveLength(4);
  expect(Math.min(...pixels.slice(0, 2))).toBeGreaterThan(100);
  expect(Math.max(...pixels.slice(2))).toBeLessThan(-100);
});
