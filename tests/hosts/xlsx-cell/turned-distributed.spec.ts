import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

test("#3756 a quarter turned distributed cell spreads along its line", async ({
  page: p,
}, info) => {
  const canvas = await openStyledSheet(
    p,
    '<cellXfs><xf/><xf><alignment textRotation="90" vertical="distributed"/></xf></cellXfs>',
    '<cols><col min="1" max="1" width="14" customWidth="1"/></cols><sheetData><row r="1" ht="90" customHeight="1"><c r="A1" s="1" t="inlineStr"><is><t>ABC</t></is></c></row></sheetData>',
  );
  /** Dark pixel rows of A1, in CSS px of the sheet canvas. */
  const extent = () =>
    canvas.evaluate((c: HTMLCanvasElement) => {
      const s = c.width / c.clientWidth;
      const data = c.getContext("2d")?.getImageData(44 * s, 62 * s, 100 * s, 116 * s).data ?? [];
      const width = 100 * s;
      const rows: number[] = [];
      for (let i = 0; i < data.length; i += 4)
        if ((data[i] ?? 255) < 110) rows.push(Math.floor(i / 4 / width) / s);
      return rows.length ? Math.max(...rows) - Math.min(...rows) : 0;
    });
  // The row is 120px tall; three letters spread over most of it instead of bunching.
  await expect.poll(extent).toBeGreaterThan(80);
  await captureSheet(p, info, 3756);
});
