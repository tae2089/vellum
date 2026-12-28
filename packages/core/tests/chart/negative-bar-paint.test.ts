import { expect, test } from "vitest";
import {
  computeBarGroupGeometry,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2905 only negative data values receive inverted fill, independent of the bar baseline", () => {
  const chart = parseOoxmlChartXml(
    '<c:plotArea><c:barChart><c:ser><c:spPr><a:solidFill><a:srgbClr val="FF0080"/></a:solidFill></c:spPr><c:invertIfNegative val="1"/><c:val><c:v>4</c:v><c:v>-2</c:v><c:v>1</c:v></c:val></c:ser></c:barChart><c:catAx><c:crossesAt val="2"/></c:catAx></c:plotArea>',
  );
  const plan = resolveChartCartesianPlan(chart);
  const bars = computeBarGroupGeometry(
    plan.primaryBars,
    plan.primaryRange,
    { x: 0, y: 0, w: 420, h: 230 },
    false,
    false,
    false,
    chart.catAxis ? { categoryAxis: chart.catAxis } : {},
  ).bars;
  expect(bars.map(({ color }) => color)).toEqual(["#ff0080", "#ffffff", "#ff0080"]);
});
