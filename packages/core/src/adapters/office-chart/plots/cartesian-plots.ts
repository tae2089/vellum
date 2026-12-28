import type { AxisDrawOptions, PlotRect } from "../../office-chart-axes.js";
import type { ChartCartesianPlan } from "../../office-chart-geometry.js";
import type { OoxmlChart } from "../../office-chart-parser.js";
import { drawAreaPlots, drawChartAreas } from "./area.js";
import { drawChartScatters } from "./scatter.js";
import { drawChartUpDownBars } from "./up-down-bars.js";

export function drawAdditionalCartesianPlots(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  count: number,
  axis: AxisDrawOptions,
): void {
  if (plan.verticalOverlay) {
    const { x, y, w, h } = plot;
    drawAreaPlots(
      ctx,
      plan.verticalOverlay.areas,
      plan.verticalOverlay.range,
      { x, y, w, h },
      0,
      chart.secondaryValAxis?.crossBetween === "midCat",
      false,
    );
    return;
  }
  drawChartAreas(ctx, plan, plot, count, axis);
  drawChartUpDownBars(ctx, plan, plot, count, axis);
  drawChartScatters(ctx, chart, plan, plot);
}

export function scatterAxisTopSpace(chart: OoxmlChart, plan?: ChartCartesianPlan): number {
  if (!plan?.scatterXRange) return 0;
  const axes = plan.scatterXGroups?.length ?? 1;
  return 14 * (chart.type === "scatter" ? axes - 1 : axes);
}

export function categorySeriesForPlot(chart: OoxmlChart, plan?: ChartCartesianPlan) {
  if (plan?.verticalOverlay) return chart.series.filter(({ seriesType }) => seriesType === "bar");
  if (plan?.scatterXRange)
    return chart.series.filter(({ seriesType }) => (seriesType ?? chart.type) !== "scatter");
  return chart.series;
}
