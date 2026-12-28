import { expect, test } from "@playwright/test";
import { table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

test("DOCX thin spacer rows stay thin #2848", async ({ page: p }) => {
  const row = (fill: string, twips: number, trPr = "") =>
    `<w:tr>${trPr}<w:tc><w:tcPr><w:shd w:fill="${fill}"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${twips}" w:lineRule="exact"/></w:pPr></w:p></w:tc></w:tr>`;
  const canvas = await openDocx(
    p,
    table(
      row("0000FF", 320) +
        row("FF0000", 120, '<w:trPr><w:trHeight w:val="100"/></w:trPr>') +
        row("00FF00", 160),
      "",
      [6000],
    ),
  );
  const heights = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(Math.round(100 * scale), 0, 1, c.height).data;
    const count = [0, 0, 0];
    for (let y = 0; y < c.height; y++) {
      const rgb = [px[y * 4], px[y * 4 + 1], px[y * 4 + 2]];
      for (const [i, channel] of [2, 0, 1].entries())
        if (rgb.every((v, k) => (k === channel ? v > 200 : v < 80))) count[i] += 1 / scale;
    }
    return count;
  });
  const [normal, spacer, small] = heights;
  expect(Math.abs(normal - 16)).toBeLessThan(3);
  expect(spacer).toBeLessThan(8);
  expect(Math.abs(small - 8)).toBeLessThan(3);
});
