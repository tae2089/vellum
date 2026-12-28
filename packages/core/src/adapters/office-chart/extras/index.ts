import type { PlotRect } from "../../office-chart-axes.js";
import type { ChartBounds, ChartCartesianPlan } from "../../office-chart-geometry.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import type { OoxmlChart } from "../chart-types.js";
import { parseUnsignedChartVal } from "../series-order.js";
import { type ChartTrendline, drawTrendlines, parseTrendlines } from "./trendline.js";

/** Accessories drawn over or under a chart's series: trendlines, error bars, a data table, shapes. */
export interface ChartExtras {
  /** The names of `unsupportedChartFeatures` that are drawn, so no notice lists them. */
  handled: string[];
  /** Keyed by the series' `c:idx`. */
  trendlines?: Record<number, ChartTrendline[]>;
}

/** The `c:ser` blocks of the plot area with the `c:idx` they are known by. */
function seriesBlocks(plotArea: string): Array<{ index: number; body: string }> {
  return matchBalancedTags(plotArea, ["c:ser"]).flatMap(({ body }, position) => {
    const idx = matchBalancedTags(body, ["c:idx", "c:dPt", "c:dLbls"]).find(
      (node) => node.tag === "c:idx",
    );
    return { index: parseUnsignedChartVal(idx?.attrs ?? "") ?? position, body };
  });
}

/** Spread into the parsed chart. */
export function parseChartExtras(_xml: string, plotArea: string): { extras?: ChartExtras } {
  if (!plotArea.includes("<c:trendline")) return {};
  const trendlines: Record<number, ChartTrendline[]> = {};
  for (const { index, body } of seriesBlocks(plotArea)) {
    const found = parseTrendlines(body);
    if (found.length) trendlines[index] = found;
  }
  if (!Object.keys(trendlines).length) return {};
  return { extras: { handled: ["trendline"], trendlines } };
}

/** Height the accessories need below the plot. */
export function chartExtrasSpace(_chart: OoxmlChart, _bounds: ChartBounds): number {
  return 0;
}

/** Called once after the series, for every chart type; `plan` is absent for pie charts. */
export function drawChartExtras(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plan: ChartCartesianPlan | undefined,
  plot: PlotRect,
  _bounds: ChartBounds,
): void {
  const extras = (chart as { extras?: ChartExtras }).extras;
  if (plan && extras?.trendlines) drawTrendlines(ctx, chart, plan, plot, extras.trendlines);
}
