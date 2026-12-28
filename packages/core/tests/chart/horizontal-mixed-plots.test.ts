import { expect, test } from "vitest";
import { withHorizontalLineOverlay } from "../../src/adapters/office-chart/horizontal-line-overlay.js";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const bar =
  '<c:barChart><c:barDir val="bar"/><c:ser><c:val><c:v>2</c:v><c:v>4</c:v></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>';
const area =
  '<c:areaChart><c:ser><c:val><c:v>20</c:v><c:v>60</c:v></c:val></c:ser><c:axId val="3"/><c:axId val="4"/></c:areaChart>';
const scatter =
  '<c:scatterChart><c:ser><c:xVal><c:v>15</c:v><c:v>90</c:v></c:xVal><c:yVal><c:v>20</c:v><c:v>60</c:v></c:yVal></c:ser><c:axId val="5"/><c:axId val="4"/></c:scatterChart>';
const axis = (id: number, pos: string, max: number) =>
  `<c:valAx><c:axId val="${id}"/><c:axPos val="${pos}"/><c:scaling><c:min val="0"/><c:max val="${max}"/></c:scaling></c:valAx>`;
const axes = axis(5, "t", 100) + axis(4, "r", 70) + axis(2, "b", 5);

test.each([bar + area, area + bar, bar + scatter, scatter + area + bar])(
  "#3741 keeps horizontal bars and independently scaled overlay plots",
  (plots) => {
    const chart = parseOoxmlChartXml(`<c:plotArea>${plots}${axes}</c:plotArea>`);
    const plan = withHorizontalLineOverlay(chart, resolveChartCartesianPlan(chart));
    expect(chart.omittedPlots).toBeUndefined();
    expect(plan.horizontal).toBe(true);
    expect(plan.primaryBars).toHaveLength(1);
    expect(plan.primaryRange.maxVal).toBe(5);
    expect(plan.verticalOverlay?.range.maxVal).toBe(70);
    if (plots.includes(area)) expect(plan.verticalOverlay?.areas).toHaveLength(1);
    if (plots.includes(scatter)) expect(plan.scatterXRange?.maxVal).toBe(100);
  },
);
