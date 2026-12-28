import { expect, test } from "vitest";
import {
  computeLineSegments,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const series = (values: number[]) =>
  `<c:ser><c:val>${values.map((v) => `<c:v>${v}</c:v>`).join("")}</c:val></c:ser>`;
test.each([
  ["stacked", [3, 5, 7], 7],
  ["percentStacked", [100, 100, 100], 100],
] as const)(
  "#2517 %s line coordinates accumulate without changing raw labels",
  (grouping, expected, max) => {
    const chart = parseOoxmlChartXml(
      `<c:lineChart><c:grouping val="${grouping}"/>${series([2, 3, 4])}${series([1, 2, 3])}</c:lineChart>`,
    );
    const plan = resolveChartCartesianPlan(chart);
    expect(plan.primaryRange.maxVal).toBeCloseTo(max);
    const item = plan.primaryLines[1];
    if (!item) throw new Error("Missing second line");
    const points = computeLineSegments(
      item,
      plan.primaryRange,
      { x: 0, y: 0, w: 400, h: 200 },
      3,
    ).flat();
    expect(points.map(({ v }) => Math.round(v))).toEqual(expected);
    expect(points.map(({ rawV }) => rawV)).toEqual([1, 2, 3]);
  },
);
