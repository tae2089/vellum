import { expect, test } from "@playwright/test";
import { openStyledSheet } from "../xlsx-style-fixture";

test("#4163 displays invalid typed dates verbatim and formats the valid date", async ({ page }) => {
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    const cells = new Set<string>();
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      cells.add(text);
      return original.call(this, text, x, y, maxWidth);
    };
    Object.assign(window, { dateCellTexts: cells });
  });
  const cells = ["2023-02-29", "2024-01-01T25:61:00", "2024-02-29T12:30:59.5"];
  const rows = cells
    .map((value, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="d"><v>${value}</v></c></row>`)
    .join("");
  await openStyledSheet(
    page,
    '<numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss.000"/></numFmts><cellXfs><xf numFmtId="164"/></cellXfs>',
    `<cols><col min="1" max="1" width="40" customWidth="1"/></cols><sheetData>${rows}</sheetData>`,
  );
  await expect
    .poll(() =>
      page.evaluate(() => [...(window as unknown as { dateCellTexts: Set<string> }).dateCellTexts]),
    )
    .toEqual(expect.arrayContaining([cells[0], cells[1], "2024-02-29 12:30:59.500"]));
});
