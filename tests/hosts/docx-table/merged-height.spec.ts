import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { fillRows } from "./fill-rows";

test("DOCX merged cell text spreads over the merged rows #2853", async ({ page: p }, info) => {
  const merged = (merge: string, lines: number) =>
    `<w:tc><w:tcPr>${merge}</w:tcPr>${'<w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:t>text</w:t></w:r></w:p>'.repeat(lines)}</w:tc>`;
  const fill = (color: string) => cell("x", `<w:shd w:fill="${color}"/>`);
  const canvas = await openDocx(
    p,
    table(
      `<w:tr>${merged('<w:vMerge w:val="restart"/>', 8)}${fill("FF0000")}</w:tr>` +
        `<w:tr>${merged("<w:vMerge/>", 1)}${fill("0000FF")}</w:tr>`,
    ),
  );
  await captureTable(p, info, 2853);
  expect(await fillRows(canvas, 300)).toEqual(["red", "blue"]);
  const red = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(Math.round(300 * scale), 0, 1, c.height).data;
    let count = 0;
    for (let i = 0; i < px.length; i += 4)
      if (px[i] > 200 && px[i + 1] < 80 && px[i + 2] < 80) count++;
    return count / scale;
  });
  // The first row keeps the height of its own short text.
  expect(red).toBeLessThan(30);
});
