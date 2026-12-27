import { expect, test } from "vitest";
import {
  computeBarGroupGeometry,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

function bars(overlap: number) {
  const series = (value: number) =>
    `<c:ser><c:val><c:numLit><c:pt idx="0"><c:v>${value}</c:v></c:pt></c:numLit></c:val></c:ser>`;
  const chart = parseOoxmlChartXml(
    `<c:barChart><c:grouping val="clustered"/>${series(5)}${series(2)}<c:overlap val='${overlap}'/></c:barChart>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  return computeBarGroupGeometry(
    plan.primaryBars,
    plan.primaryRange,
    { x: 0, y: 0, w: 100, h: 100 },
    false,
    false,
    false,
  ).bars;
}

test.each([
  [100, 0],
  [50, 0.5],
  [0, 1],
  [-100, 2],
])("#2910 overlap %i yields a spacing of %f bar widths", (overlap, spacing) => {
  const [first, second] = bars(overlap);
  if (!first || !second) throw new Error("Expected two bars");
  expect(second.x - first.x).toBeCloseTo(first.w * spacing);
  expect(second.x + second.w + first.x).toBeCloseTo(100);
});
