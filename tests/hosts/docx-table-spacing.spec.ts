import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, table } from "./docx-table-fixture";

test("DOCX cell margins override only specified table edges and spacing separates fills #2416", async ({
  page: p,
}, info) => {
  const defaults =
    '<w:tblCellMar><w:top w:w="200"/><w:left w:w="400"/><w:right w:w="400"/><w:bottom w:w="200"/></w:tblCellMar>';
  const custom = '<w:tcMar><w:left w:w="600"/><w:top w:w="300"/></w:tcMar>';
  const blue = '<w:shd w:fill="0000FF"/>';
  const body =
    table(`<w:tr>${cell("Text")}${cell("Text", custom)}</w:tr>`, defaults) +
    table(
      `<w:tr>${cell("", blue)}${cell("", blue)}</w:tr>`.repeat(2),
      '<w:tblCellSpacing w:w="100" w:type="dxa"/>',
    );
  const canvas = await openTable(p, body);
  await captureTable(p, info, 2416);
  const data = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    const first = [
      { x: 595, y: 842 },
      { x: 595, y: 842 },
    ];
    const blueX = new Set<number>(),
      blueY = new Set<number>();
    for (let i = 0; i < px.length; i += 4) {
      const x = (i / 4) % c.width,
        y = Math.floor(i / 4 / c.width);
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (b > 200 && r < 60 && g < 60) {
        blueX.add(x);
        blueY.add(y);
      }
      if (
        r < 90 &&
        g < 90 &&
        b < 90 &&
        x > 60 * scale &&
        x < 340 * scale &&
        Math.abs(x - 204 * scale) > 3 * scale
      ) {
        const point = first[Number(x > 204 * scale)];
        point.x = Math.min(point.x, x / scale);
        point.y = Math.min(point.y, y / scale);
      }
    }
    const gap = (axis: Set<number>) => {
      const a = [...axis].sort((a, b) => a - b);
      return Math.max(...a.map((v, i) => (i ? v - a[i - 1] - 1 : 0))) / scale;
    };
    return { first, dx: gap(blueX), dy: gap(blueY) };
  });
  expect(Math.abs(data.first[0].x - 74)).toBeLessThan(4);
  expect(Math.abs(data.first[1].x - 234)).toBeLessThan(4);
  expect(Math.abs(data.first[1].y - data.first[0].y - 5)).toBeLessThan(2);
  for (const gap of [data.dx, data.dy]) expect(gap).toBeGreaterThanOrEqual(4);
});
