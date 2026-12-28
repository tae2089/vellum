import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { chartShapeLabel, chartUserShapesWorkbook } from "./chart-user-shapes-fixture.js";

async function chartWith(include: boolean) {
  const { sheets } = await parseXlsxArchive(await chartUserShapesWorkbook(include), "marked.xlsx");
  return sheets[0]?.charts?.[0]?.chart;
}

test("XLSX chart userShapes part is resolved relative to its chart and removes the omission #3393", async () => {
  const chart = await chartWith(true);
  const shape = chart?.extras?.userShapes?.[0];
  expect(shape && "lines" in shape ? shape.lines[0]?.text : undefined).toBe(chartShapeLabel);
  expect(chart?.omittedFeatures ?? []).not.toContain("user shapes");
  expect(chart?.series[0]?.values).toEqual([4, 8]);
});

test("a missing chart drawing leaves the ordinary chart and its omission notice #3393", async () => {
  const chart = await chartWith(false);
  expect(chart?.series[0]?.values).toEqual([4, 8]);
  expect(chart?.omittedFeatures).toContain("user shapes");
});
