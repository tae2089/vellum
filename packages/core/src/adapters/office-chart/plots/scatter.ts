import { computeAxisRange, type PlotRect, type ValueRange } from "../../office-chart-axes.js";
import type {
  ChartCartesianPlan,
  ChartLinePoint,
  IndexedChartSeries,
} from "../../office-chart-geometry.js";
import { resolveSeriesColor } from "../../office-chart-legend.js";
import type { OoxmlChart, OoxmlChartSeries } from "../../office-chart-parser.js";
import { axisValueFraction, valueAxisCoordinate } from "../axis-crossing.js";
import { traceSmoothChartLine } from "../line-appearance.js";
import { formatValueAxisTick, valueAxisTicks } from "../value-axis-ticks.js";

export type ChartScatterStyle =
  "line" | "lineMarker" | "smooth" | "smoothMarker" | "marker" | "none";

export function parseScatterStyle(xml: string): ChartScatterStyle {
  const value =
    /<c:scatterStyle\b[^>]*\bval\s*=\s*["'](lineMarker|line|smoothMarker|smooth|marker|none)["']/.exec(
      xml,
    )?.[1];
  switch (value) {
    case "line":
    case "lineMarker":
    case "smooth":
    case "smoothMarker":
    case "none":
      return value;
    default:
      return "marker";
  }
}

export function resolveScatterXRange(
  chart: OoxmlChart,
  items: readonly IndexedChartSeries[],
): ValueRange | undefined {
  if (!items.length) return undefined;
  const input = items.map(({ series }) => ({
    ...series,
    seriesType: "line" as const,
    values: series.xValues ?? [],
  }));
  return computeAxisRange(input, false, false, "line", chart.scatterXAxis ?? {});
}

export function scatterSeriesPoints(
  series: OoxmlChartSeries,
  xRange: ValueRange,
  yRange: ValueRange,
  plot: PlotRect,
): Array<ChartLinePoint | null> {
  return series.values.map((v, index) => {
    const xValue = series.xValues?.[index];
    if (xValue === undefined || !Number.isFinite(xValue) || !Number.isFinite(v)) return null;
    const fraction = axisValueFraction(xRange, xValue);
    const y = valueAxisCoordinate(plot, yRange, v, false);
    if (!Number.isFinite(fraction) || !Number.isFinite(y)) return null;
    return { index, x: plot.x + fraction * plot.w, y, v, rawV: v };
  });
}

function drawScatterStroke(
  ctx: CanvasRenderingContext2D,
  points: readonly (ChartLinePoint | null)[],
  smooth: boolean,
): void {
  let segment: ChartLinePoint[] = [];
  ctx.beginPath();
  for (const point of [...points, null]) {
    if (point) {
      segment.push(point);
      continue;
    }
    for (const [i, p] of segment.entries()) {
      if (i === 0) ctx.moveTo(p.x, p.y);
      else if (smooth) traceSmoothChartLine(ctx, segment, i, p);
      else ctx.lineTo(p.x, p.y);
    }
    segment = [];
  }
  ctx.stroke();
}

function drawScatterGroup(
  ctx: CanvasRenderingContext2D,
  items: readonly IndexedChartSeries[],
  x: ValueRange,
  y: ValueRange,
  plot: PlotRect,
): void {
  for (const item of items) {
    const style = item.series.scatterStyle ?? "marker";
    const stroke = style.startsWith("line") || style.startsWith("smooth");
    const markers = style === "marker" || style.endsWith("Marker");
    const points = scatterSeriesPoints(item.series, x, y, plot);
    const color = resolveSeriesColor(item.series, item.colorIndex);
    if (stroke && !item.series.noFill) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      drawScatterStroke(ctx, points, style.startsWith("smooth"));
    }
    if (!markers) continue;
    ctx.fillStyle = color;
    for (const p of points) {
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
}

function drawScatterXAxis(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
  range: ValueRange,
): void {
  const axis = chart.scatterXAxis;
  if (axis?.deleted) return;
  const top = chart.type !== "scatter";
  const baseline = top ? plot.y : plot.y + plot.h;
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plot.x, baseline);
  ctx.lineTo(plot.x + plot.w, baseline);
  ctx.stroke();
  if (axis?.tickLblPos === "none") return;
  ctx.fillStyle = chart.textAppearance?.color ?? "#475569";
  ctx.font = "400 9px system-ui, sans-serif";
  ctx.textAlign = "center";
  const { values, step } = valueAxisTicks(range);
  const stride = Math.max(1, Math.ceil((28 * values.length) / Math.max(1, plot.w)));
  for (const [i, v] of values.entries()) {
    if (i % stride) continue;
    const x = valueAxisCoordinate(plot, range, v, true);
    ctx.fillText(
      formatValueAxisTick(v, step, axis, false, axis?.numFmt, chart.date1904),
      x,
      baseline + (top ? -4 : 11),
      Math.min(46, plot.w),
    );
  }
}

export function drawChartScatters(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  plot: PlotRect,
): void {
  const x = plan.scatterXRange;
  if (!x) return;
  ctx.save();
  drawScatterXAxis(ctx, chart, plot, x);
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  drawScatterGroup(ctx, plan.primaryScatters ?? [], x, plan.primaryRange, plot);
  if (plan.secondaryRange)
    drawScatterGroup(ctx, plan.secondaryScatters ?? [], x, plan.secondaryRange, plot);
  ctx.restore();
}
