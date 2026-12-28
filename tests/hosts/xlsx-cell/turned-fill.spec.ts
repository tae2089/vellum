import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

test("#3478 a turned cell is filled and a distributed stack spreads", async ({ page: p }, info) => {
  const canvas = await openStyledSheet(
    p,
    '<numFmts><numFmt numFmtId="164" formatCode="**0"/></numFmts><cellXfs><xf/><xf numFmtId="164"><alignment textRotation="45"/></xf><xf><alignment textRotation="255" vertical="distributed"/></xf></cellXfs>',
    '<cols><col min="1" max="2" width="14" customWidth="1"/></cols><sheetData><row r="1" ht="90" customHeight="1"><c r="A1" s="1"><v>5</v></c><c r="B1" s="2" t="inlineStr"><is><t>ABC</t></is></c></row></sheetData>',
  );
  /** Dark pixels of a box given in CSS px of the sheet canvas. */
  const ink = (x: number, y: number, w: number, h: number) =>
    canvas.evaluate(
      (c: HTMLCanvasElement, at) => {
        const s = c.width / c.clientWidth;
        const data =
          c.getContext("2d")?.getImageData(at[0] * s, at[1] * s, at[2] * s, at[3] * s).data ?? [];
        return data.filter((v, i) => i % 4 === 0 && v < 110).length;
      },
      [x, y, w, h] as const,
    );
  // On the sheet canvas A1 is about x 42..146 and y 60..180; B1 is beside it.
  await expect.poll(() => ink(70, 90, 50, 50)).toBeGreaterThan(10);
  await captureSheet(p, info, 3478);
  // B1's first letter is at the top and its last at the bottom.
  expect(await ink(152, 60, 30, 18)).toBeGreaterThan(10);
  expect(await ink(152, 161, 30, 18)).toBeGreaterThan(10);
});
