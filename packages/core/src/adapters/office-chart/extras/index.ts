import type { PlotRect } from "../../office-chart-axes.js";
import type { ChartBounds, ChartCartesianPlan } from "../../office-chart-geometry.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import type { OoxmlChart } from "../chart-types.js";
import { parseUnsignedChartVal } from "../series-order.js";
import { type ChartErrorBar, drawErrorBars, parseErrorBars } from "./error-bars.js";
import { type ChartTrendline, drawTrendlines, parseTrendlines } from "./trendline.js";

/** Accessories drawn over or under a chart's series: trendlines, error bars, a data table, shapes. */
export interface ChartExtras {
  /** The names of `unsupportedChartFeatures` that are drawn, so no notice lists them. */
  handled: string[];
  /** Keyed by the series' `c:idx`. */
  trendlines?: Record<number, ChartTrendline[]>;
  errorBars?: Record<number, ChartErrorBar[]>;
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

/** What `parse` finds in each series, keyed by `c:idx`; undefined when no series has any. */
function perSeries<T>(
  plotArea: string,
  tag: string,
  parse: (serXml: string) => T[],
): Record<number, T[]> | undefined {
  if (!plotArea.includes(tag)) return undefined;
  const out: Record<number, T[]> = {};
  for (const { index, body } of seriesBlocks(plotArea)) {
    const found = parse(body);
    if (found.length) out[index] = found;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Spread into the parsed chart. */
export function parseChartExtras(_xml: string, plotArea: string): { extras?: ChartExtras } {
  const trendlines = perSeries(plotArea, "<c:trendline", parseTrendlines);
  const errorBars = perSeries(plotArea, "<c:errBars", parseErrorBars);
  const handled = [...(trendlines ? ["trendline"] : []), ...(errorBars ? ["error bars"] : [])];
  if (!handled.length) return {};
  return {
    extras: {
      handled,
      ...(trendlines ? { trendlines } : {}),
      ...(errorBars ? { errorBars } : {}),
    },
  };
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
  if (!plan || !extras) return;
  if (extras.errorBars) drawErrorBars(ctx, chart, plan, plot, extras.errorBars);
  if (extras.trendlines) drawTrendlines(ctx, chart, plan, plot, extras.trendlines);
}
