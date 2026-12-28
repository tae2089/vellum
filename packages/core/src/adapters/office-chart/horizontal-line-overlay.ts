import { computeAxisRange, type PlotRect, type ValueRange } from "../office-chart-axes.js";
import type {
  ChartBounds,
  ChartCartesianPlan,
  IndexedChartSeries,
} from "../office-chart-geometry.js";
import { AXIS_LABEL_FONT_SIZE } from "../office-chart-labels.js";
import type { OoxmlChart } from "../office-chart-parser.js";
import { strokeSeriesLine } from "../office-chart-series-render.js";
import { drawAxisLines } from "./axis-lines.js";
import { lineSeriesForAxis } from "./line-stack.js";
import { isHorizontalChartCombo } from "./plot-support.js";
import { drawChartScatters } from "./plots/scatter.js";
import { drawVerticalValueTicks, valueAxisTicks } from "./value-axis-ticks.js";

export interface ChartLineOverlay {
  items: readonly IndexedChartSeries[];
  areas: readonly IndexedChartSeries[];
  range: ValueRange;
  format?: string;
}

/** Horizontal bars use their X value scale; overlaid plots share a separate Y scale. */
export function withHorizontalLineOverlay(
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
): ChartCartesianPlan {
  if (!isHorizontalChartCombo(chart)) return plan;
  const bars = [...plan.primaryBars, ...plan.secondaryBars].sort(
    (a, b) => a.colorIndex - b.colorIndex,
  );
  const lines = [...plan.primaryLines, ...plan.secondaryLines];
  const areas = [...(plan.primaryAreas ?? []), ...(plan.secondaryAreas ?? [])];
  const scatters = [...(plan.primaryScatters ?? []), ...(plan.secondaryScatters ?? [])];
  const items = [...lines, ...areas, ...scatters];
  const primaryRange = computeAxisRange(
    bars.map(({ series }) => series),
    plan.stacked,
    plan.percentStacked,
    "bar",
    chart.valAxis,
  );
  const range = computeAxisRange(
    items.map(lineSeriesForAxis),
    false,
    false,
    areas.length ? "area" : "line",
    chart.secondaryValAxis ?? {},
  );
  const format =
    chart.secondaryValAxis?.numFmt ??
    items.find(({ series }) => series.valueFormatCode)?.series.valueFormatCode;
  return {
    ...plan,
    horizontal: true,
    primaryRange,
    secondaryRange: null,
    primaryBars: bars,
    secondaryBars: [],
    valFmt:
      chart.valAxis?.numFmt ??
      bars.find(({ series }) => series.valueFormatCode)?.series.valueFormatCode,
    verticalOverlay: { items: lines, areas, range, ...(format ? { format } : {}) },
    hasSecondary: true,
  };
}

export function drawHorizontalChartLineOverlay(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
  bounds: ChartBounds,
  plan: ChartCartesianPlan,
): void {
  const overlay = plan.verticalOverlay;
  if (!overlay) return;
  const { items, range, format } = overlay;
  const axis = chart.secondaryValAxis;
  const right = plot.x + plot.w;
  drawAxisLines(ctx, plot, { vertical: axis?.deleted ? undefined : right, horizontal: undefined });
  if (!axis?.deleted && axis?.tickLblPos !== "none") {
    ctx.fillStyle = chart.textAppearance?.color ?? "#475569";
    ctx.font = `400 ${AXIS_LABEL_FONT_SIZE}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    drawVerticalValueTicks(ctx, plot, range, valueAxisTicks(range), right + 4, {
      axis,
      percentStacked: false,
      fmt: format,
      date1904: chart.date1904,
      bounds,
    });
  }
  // Use the line's own category slots, not the horizontal bars' date/category scale.
  const linePlot = { x: plot.x, y: plot.y, w: plot.w, h: plot.h };
  const count = Math.max(
    0,
    ...items.map(({ series }) => Math.max(series.categories.length, series.values.length)),
  );
  for (const item of items)
    strokeSeriesLine(
      ctx,
      item,
      range,
      linePlot,
      count,
      true,
      format,
      axis?.crossBetween === "midCat",
    );
  drawChartScatters(ctx, chart, { ...plan, primaryRange: range, secondaryRange: range }, linePlot);
  ctx.textAlign = "left";
}
