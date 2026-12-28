import { expect, test } from "vitest";
import {
  computeLineSegments,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test.each([
  ["gap", [[4], [4]]],
  ["span", [[4, 4]]],
  ["zero", [[4, 0, 4]]],
] as const)("#2519 displays empty line samples as %s", (mode, expected) => {
  const chart = parseOoxmlChartXml(
    `<c:chart><c:plotArea><c:lineChart><c:ser><c:cat><c:v>A</c:v><c:v>B</c:v><c:v>C</c:v></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="2"><c:v>4</c:v></c:pt></c:numLit></c:val></c:ser></c:lineChart></c:plotArea><c:dispBlanksAs val="${mode}"/></c:chart>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  const item = plan.primaryLines[0];
  if (!item) throw new Error("Missing line series");
  expect(
    computeLineSegments(item, plan.primaryRange, { x: 0, y: 0, w: 400, h: 200 }, 3).map((segment) =>
      segment.map(({ v }) => v),
    ),
  ).toEqual(expected);
});
