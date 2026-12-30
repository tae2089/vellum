import { expect, test } from "vitest";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const series = (name: string, values: number[]) =>
  `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:val>${values.map((v) => `<c:v>${v}</c:v>`).join("")}</c:val></c:ser>`;

test("#3387 preserves both area and ordinary column series and their legend", () => {
  const chart = parseOoxmlChartXml(
    `<c:chart><c:plotArea><c:barChart>${series("Column", [1, 4])}</c:barChart><c:areaChart>${series("Area", [3, 8])}</c:areaChart></c:plotArea><c:legend/></c:chart>`,
  );
  expect(resolveLegendItems(chart).map(({ label }) => label)).toEqual(["Column", "Area"]);
  expect(chart.omittedPlots).toBeUndefined();
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.primaryBars).toHaveLength(1);
  expect(plan.primaryAreas?.[0]?.series.values).toEqual([3, 8]);
  expect(plan.primaryRange.maxVal).toBeGreaterThanOrEqual(8);
});

test("#3387 stacks area independently of the neighboring bars for axis fitting", () => {
  const chart = parseOoxmlChartXml(
    `<c:plotArea><c:areaChart><c:grouping val="stacked"/>${series("First", [3, 4])}${series("Second", [2, 4])}</c:areaChart><c:barChart>${series("Column", [2, 1])}</c:barChart></c:plotArea>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.primaryAreas?.[1]?.areaBaseValues).toEqual([3, 4]);
  expect(plan.primaryAreas?.[1]?.plotValues).toEqual([5, 8]);
  expect(plan.primaryRange.maxVal).toBeGreaterThanOrEqual(8);
  expect(plan.stacked).toBe(false);
});

test("#4535 stacks a negative area value onto the running total of the series below it", () => {
  const chart = parseOoxmlChartXml(
    `<c:plotArea><c:areaChart><c:grouping val="stacked"/>${series("Seoul", [32, 41, 38, 52])}${series("Busan", [21, -6, 30, 34])}</c:areaChart></c:plotArea>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.primaryAreas?.[1]?.areaBaseValues).toEqual([32, 41, 38, 52]);
  expect(plan.primaryAreas?.[1]?.plotValues).toEqual([53, 35, 68, 86]);
  expect(plan.primaryRange.minVal).toBe(0);
  expect(plan.primaryRange.maxVal).toBeGreaterThanOrEqual(86);
});

test("#4535 keeps a percent stacked area with a negative value on one running total", () => {
  const chart = parseOoxmlChartXml(
    `<c:plotArea><c:areaChart><c:grouping val="percentStacked"/>${series("First", [75, 50])}${series("Second", [-25, 50])}</c:areaChart></c:plotArea>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.primaryAreas?.[1]?.areaBaseValues).toEqual([75, 50]);
  expect(plan.primaryAreas?.[1]?.plotValues).toEqual([50, 100]);
});
