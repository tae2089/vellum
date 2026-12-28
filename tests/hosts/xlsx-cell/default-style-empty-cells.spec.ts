import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

test("#3477 the default cell style fills empty cells too", async ({ page: p }, info) => {
  const canvas = await openStyledSheet(
    p,
    '<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><cellXfs><xf fillId="1"/></cellXfs>',
    '<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="C1"><v>2</v></c></row><row r="3"><c r="B3"><v>3</v></c></row></sheetData>',
  );
  // Row 2 is stored nowhere; its cells are yellow like the others.
  const yellow = () =>
    canvas.evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
      const s = c.width / c.clientWidth;
      const at = (x: number, y: number) => {
        const i = (Math.round(y * s) * c.width + Math.round(x * s)) * 4;
        return (data[i] ?? 0) > 200 && (data[i + 1] ?? 0) > 200 && (data[i + 2] ?? 255) < 80;
      };
      // The middle of rows 2 of columns A and B.
      return [at(60, 90), at(170, 90)];
    });
  await expect.poll(yellow).toEqual([true, true]);
  await captureSheet(p, info, 3477);
});
