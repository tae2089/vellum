import { expect, test } from "vitest";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import {
  computeBarGroupGeometry,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2904 varied bar colors and point legend use the same theme slots and overrides", () => {
  const chart = parseOoxmlChartXml(
    '<c:barChart><c:varyColors val="1"/><c:ser><c:cat><c:v>One</c:v><c:v>Two</c:v><c:v>Three</c:v></c:cat><c:val><c:v>3</c:v><c:v>5</c:v><c:v>4</c:v></c:val><c:dPt><c:idx val="2"/><c:spPr><a:solidFill><a:srgbClr val="5599BB"/></a:solidFill></c:spPr></c:dPt></c:ser></c:barChart>',
  );
  const themed = resolveChartTheme(
    chart,
    new Map([
      ["accent1", "#983234"],
      ["accent2", "#258743"],
    ]),
  );
  const plan = resolveChartCartesianPlan(themed);
  const geo = computeBarGroupGeometry(
    plan.primaryBars,
    plan.primaryRange,
    { x: 0, y: 0, w: 500, h: 300 },
    false,
    false,
    false,
  );
  expect(geo.bars.map(({ color }) => color)).toEqual(["#983234", "#258743", "#5599bb"]);
  expect(resolveLegendItems(themed)).toEqual([
    { label: "One", color: "#983234" },
    { label: "Two", color: "#258743" },
    { label: "Three", color: "#5599bb" },
  ]);
});
