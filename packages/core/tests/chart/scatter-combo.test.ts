import { expect, test } from "vitest";
import { scatterSeriesPoints } from "../../src/adapters/office-chart/plots/scatter.js";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const line =
  '<c:lineChart><c:ser><c:tx><c:v>Line</c:v></c:tx><c:val><c:v>4</c:v><c:v>8</c:v><c:v>3</c:v></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart>';
const scatter =
  '<c:scatterChart><c:scatterStyle val="marker"/><c:ser><c:tx><c:v>Scatter</c:v></c:tx><c:xVal><c:numLit><c:pt idx="0"><c:v>0</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>8</c:v></c:pt></c:numLit></c:xVal><c:yVal><c:numLit><c:pt idx="0"><c:v>3</c:v></c:pt><c:pt idx="2"><c:v>6</c:v></c:pt></c:numLit></c:yVal></c:ser><c:axId val="3"/><c:axId val="2"/></c:scatterChart>';

test.each([line + scatter, scatter + line])(
  "#3388 uses numeric X positions and keeps the adjacent line and legend",
  (body) => {
    const axes =
      '<c:valAx><c:axId val="3"/><c:axPos val="t"/><c:scaling><c:min val="0"/><c:max val="10"/></c:scaling></c:valAx><c:valAx><c:axId val="2"/><c:axPos val="l"/><c:scaling><c:min val="0"/><c:max val="8"/></c:scaling></c:valAx>';
    const chart = parseOoxmlChartXml(
      `<c:chart><c:plotArea>${body}${axes}</c:plotArea><c:legend/></c:chart>`,
    );
    expect(
      resolveLegendItems(chart)
        .map(({ label }) => label)
        .sort(),
    ).toEqual(["Line", "Scatter"]);
    const plan = resolveChartCartesianPlan(chart);
    expect(plan.primaryLines).toHaveLength(1);
    const item = plan.primaryScatters?.[0];
    if (!item || !plan.scatterXRange) throw new Error("Scatter is missing");
    expect(plan.scatterXRange).toMatchObject({ minVal: 0, maxVal: 10 });
    expect(item.series.xValues).toEqual([0, 2, 8]);
    expect(item.series.values).toEqual([3, NaN, 6]);
    const points = scatterSeriesPoints(item.series, plan.scatterXRange, plan.primaryRange, {
      x: 0,
      y: 0,
      w: 100,
      h: 80,
    });
    expect(points.map((p) => (p ? [p.x, p.y] : null))).toEqual([[0, 50], null, [80, 20]]);
  },
);
