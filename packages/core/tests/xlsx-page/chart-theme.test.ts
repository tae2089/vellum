import { expect, test } from "vitest";
import { createZipReadBudget, listZipEntries } from "../../src/adapters/office-zip.js";
import { parseXlsxSheetCharts } from "../../src/adapters/xlsx/xlsx-charts.js";
import { chartSheetWorkbook } from "./chart-sheet-fixture.js";

test("linked chart series applies the supplied workbook scheme color #2521", async () => {
  const bytes = chartSheetWorkbook("B32D66");
  const drawing = await parseXlsxSheetCharts(
    bytes,
    listZipEntries(bytes),
    "xl/chartsheets/sheet2.xml",
    '<chartsheet><drawing r:id="draw"/></chartsheet>',
    createZipReadBudget(),
    new Map([["accent4", "#b32d66"]]),
  );
  expect(drawing.charts[0]?.chart?.series[0]?.color).toBe("#b32d66");
});
