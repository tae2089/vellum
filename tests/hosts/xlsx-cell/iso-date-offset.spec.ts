import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function drawDates(page: Page, values: readonly string[]) {
  const rows = values.map((value, i) => {
    const row = i + 1;
    return `<row r="${row}"><c r="A${row}" t="d" s="1"><v>${value}</v></c></row>`;
  });
  const canvas = await openStyledSheet(
    page,
    '<numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts><cellXfs><xf/><xf numFmtId="164"/></cellXfs>',
    `<cols><col min="1" max="1" width="38" customWidth="1"/></cols><sheetData>${rows.join("")}</sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

test("XLSX ISO date cells display their UTC date and time #4164", async ({ page }, info) => {
  const actual = await drawDates(page, [
    "2024-01-01T09:00:00+09:00",
    "2024-01-01T00:30:00+09:00",
    "2024-01-31T22:45:00-03:30",
    "2024-01-01T09:00:00+00:00",
    "2024-01-01T09:00:00Z",
    "2024-01-01T09:00:00+09:60",
  ]);
  await captureSheet(page, info, 4164);
  const expected = await drawDates(page, [
    "2024-01-01T00:00:00Z",
    "2023-12-31T15:30:00Z",
    "2024-02-01T02:15:00Z",
    "2024-01-01T09:00:00Z",
    "2024-01-01T09:00:00Z",
    "2024-01-01T09:00:00+09:60",
  ]);
  expect(actual === expected).toBe(true);
});
