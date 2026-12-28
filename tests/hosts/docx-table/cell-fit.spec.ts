import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

test("DOCX noWrap and tcFitText cells keep their text on one line #2479", async ({
  page: p,
}, info) => {
  const long = "alpha beta gamma delta";
  const row = (tcPr: string) => `<w:tr>${cell(long, tcPr)}</w:tr>`;
  const canvas = await openDocx(
    p,
    `${table(row("<w:tcFitText/>"), "", [1500])}<w:p/>${table(row("<w:noWrap/>"), "", [1500])}`,
  );
  await captureTable(p, info, 2479);
  // Rightmost glyph pixel of each table's single row; squeezed glyphs are grey, not black.
  const right = (top: number) =>
    canvas.evaluate((c: HTMLCanvasElement, y: number) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw Error("No canvas");
      const scale = c.width / 595;
      const [w, h] = [Math.round(300 * scale), Math.round(12 * scale)];
      const px = ctx.getImageData(0, Math.round(y * scale), w, h).data;
      let edge = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] < 170) edge = Math.max(edge, (i / 4) % w);
      return edge / scale;
    }, top);
  // One 11.5pt row each, then the empty paragraph: rows start at 54pt and about 77pt.
  expect(await right(56)).toBeGreaterThan(100);
  expect(await right(56)).toBeLessThan(130);
  expect(await right(78)).toBeGreaterThan(160);
});
