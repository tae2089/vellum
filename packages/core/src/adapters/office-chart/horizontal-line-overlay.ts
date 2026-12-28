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
import { isHorizontalLineCombo } from "./plot-support.js";
import { drawVerticalValueTicks, valueAxisTicks } from "./value-axis-ticks.js";

export interface ChartLineOverlay {
  items: readonly IndexedChartSeries[];
  range: ValueRange;
  format?: string;
}

/** Horizontal bars use their x value scale; the overlaid line has a separate y scale. */
export function withHorizontalLineOverlay(
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
): ChartCartesianPlan {
  if (!isHorizontalLineCombo(chart)) return plan;
  const bars = [...plan.primaryBars, ...plan.secondaryBars].sort(
    (a, b) => a.colorIndex - b.colorIndex,
  );
  const lines = [...plan.primaryLines, ...plan.secondaryLines];
  const primaryRange = computeAxisRange(
    bars.map(({ series }) => series),
    plan.stacked,
    plan.percentStacked,
    "bar",
    chart.valAxis,
  );
  const range = computeAxisRange(
    lines.map(({ series }) => series),
    false,
    false,
    "line",
    chart.secondaryValAxis ?? {},
  );
  const format =
    chart.secondaryValAxis?.numFmt ??
    lines.find(({ series }) => series.valueFormatCode)?.series.valueFormatCode;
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
    verticalOverlay: { items: lines, range, ...(format ? { format } : {}) },
    hasSecondary: true,
  };
}

export function drawHorizontalChartLineOverlay(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
  bounds: ChartBounds,
  overlay: ChartLineOverlay,
): void {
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
  ctx.textAlign = "left";
}
