import { expect, test } from "vitest";
import { chartNotice } from "../../src/adapters/office-chart/plot-support.js";
import {
  computeBarGroupGeometry,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const chartXml = (v: number, grouping = "stacked") =>
  `<c:plotArea><c:barChart><c:grouping val="${grouping}"/><c:ser><c:val><c:v>10</c:v></c:val></c:ser><c:ser><c:val><c:v>${v}</c:v></c:val></c:ser></c:barChart><c:valAx><c:scaling><c:min val="1"/><c:max val="100"/><c:logBase val="10"/></c:scaling></c:valAx></c:plotArea>`;

test("#3382 stacks positive contributions in value space before projecting to log coordinates", () => {
  const chart = parseOoxmlChartXml(chartXml(90));
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.primaryRange.logBase).toBe(10);
  const { bars } = computeBarGroupGeometry(
    plan.primaryBars,
    plan.primaryRange,
    { x: 0, y: 0, w: 100, h: 200 },
    false,
    true,
    false,
  );
  expect(bars[0]?.y).toBeCloseTo(100);
  expect(bars[0]?.h).toBeCloseTo(100);
  expect(bars[1]?.y).toBeCloseTo(0);
  expect(bars[1]?.h).toBeCloseTo(100);
});

test.each([
  [-90, "stacked"],
  [90, "percentStacked"],
])("#3382 announces the fallback for %s (%s)", (v, grouping) => {
  const chart = parseOoxmlChartXml(chartXml(v, grouping));
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.primaryRange.logBase).toBeUndefined();
  expect(chartNotice(chart, plan)).toContain("Log scale unavailable for this stacked chart");
});
