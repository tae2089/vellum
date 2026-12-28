import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

const STYLES =
  '<fills><fill/><fill><patternFill patternType="gray125"/></fill><fill><gradientFill type="path" left="0.5" right="0.5" top="0.5" bottom="0.5"><stop position="0"><color rgb="FFFF0000"/></stop><stop position="1"><color rgb="FF0000FF"/></stop></gradientFill></fill></fills><cellXfs><xf/><xf fillId="2"/></cellXfs>';

test("#2944 a path gradient spreads from the middle of the cell", async ({ page: p }, info) => {
  const canvas = await openStyledSheet(
    p,
    STYLES,
    '<cols><col min="1" max="1" width="30" customWidth="1"/></cols><sheetData><row r="1" ht="60" customHeight="1"><c r="A1" s="1"/></row></sheetData>',
  );
  await captureSheet(p, info, 2944);
  const red = await canvas.evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
    let [left, top, right, bottom] = [c.width, c.height, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      // The cell is the only saturated red-to-blue thing on the sheet.
      if ((data[i + 1] ?? 0) > 40 || (data[i] ?? 0) + (data[i + 2] ?? 0) < 210) continue;
      const x = (i / 4) % c.width;
      const y = Math.floor(i / 4 / c.width);
      [left, top, right, bottom] = [
        Math.min(left, x),
        Math.min(top, y),
        Math.max(right, x),
        Math.max(bottom, y),
      ];
    }
    const at = (fx: number, fy: number) => {
      const x = Math.round(left + (right - left) * fx);
      const y = Math.round(top + (bottom - top) * fy);
      return data[(y * c.width + x) * 4] ?? 0;
    };
    return {
      middle: at(0.5, 0.5),
      edges: [at(0.04, 0.5), at(0.96, 0.5), at(0.5, 0.08), at(0.5, 0.92)],
    };
  });
  expect(red.middle).toBeGreaterThan(200);
  for (const edge of red.edges) expect(edge).toBeLessThan(90);
});
