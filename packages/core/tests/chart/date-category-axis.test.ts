import { expect, test } from "vitest";
import {
  computeBarGroupGeometry,
  computeChartPlotRect,
  computeLineSegments,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test.each(["lineChart", "barChart"])("#2574 %s spaces samples by elapsed days", (kind) => {
  const chart = parseOoxmlChartXml(
    `<c:plotArea><c:${kind}><c:ser><c:cat><c:numLit><c:v>46100</c:v><c:v>46101</c:v><c:v>46109</c:v><c:v>46110</c:v></c:numLit></c:cat><c:val><c:v>2</c:v><c:v>3</c:v><c:v>4</c:v><c:v>5</c:v></c:val></c:ser></c:${kind}><c:dateAx/></c:plotArea>`,
  );
  const plot = computeChartPlotRect(chart, { x: 0, y: 0, width: 400, height: 250 }, false, false);
  const plan = resolveChartCartesianPlan(chart);
  const line = plan.primaryLines[0];
  const xs = line
    ? computeLineSegments(line, plan.primaryRange, plot, 4)
        .flat()
        .map(({ x }) => x)
    : computeBarGroupGeometry(
        plan.primaryBars,
        plan.primaryRange,
        plot,
        false,
        false,
        false,
      ).bars.map(({ x, w }) => x + w / 2);
  const [a = 0, b = 0, c = 0, d = 0] = xs;
  expect(b - a).toBeCloseTo(d - c);
  expect(c - b).toBeCloseTo((b - a) * 8);
});
