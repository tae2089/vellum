import { expect, test } from "vitest";
import { parseXlsxArchive } from "../xlsx-test-parse.js";
import { chartSheetWorkbook } from "./chart-sheet-fixture.js";

test("linked chart series applies the supplied workbook scheme color #2521", async () => {
  const bytes = chartSheetWorkbook("B32D66");
  const wb = await parseXlsxArchive(bytes, "chart-theme.xlsx");
  const chartSheet = wb.sheets.find((s) => s.chartSheet);
  expect(chartSheet?.charts?.[0]?.chart?.series[0]?.color).toBe("#b32d66");
});
