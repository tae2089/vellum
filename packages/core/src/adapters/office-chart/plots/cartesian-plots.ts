import type { AxisDrawOptions, PlotRect } from "../../office-chart-axes.js";
import type { ChartCartesianPlan } from "../../office-chart-geometry.js";
import type { OoxmlChart } from "../../office-chart-parser.js";
import { drawChartAreas } from "./area.js";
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
  drawChartAreas(ctx, plan, plot, count, axis);
  drawChartUpDownBars(ctx, plan, plot, count, axis);
  drawChartScatters(ctx, chart, plan, plot);
}

export function scatterAxisTopSpace(chart: OoxmlChart, plan?: ChartCartesianPlan): number {
  return plan?.scatterXRange && chart.type !== "scatter" ? 14 : 0;
}

export function categorySeriesForPlot(chart: OoxmlChart, plan?: ChartCartesianPlan) {
  if (plan?.verticalOverlay) return chart.series.filter(({ seriesType }) => seriesType === "bar");
  if (plan?.scatterXRange)
    return chart.series.filter(({ seriesType }) => (seriesType ?? chart.type) !== "scatter");
  return chart.series;
}
