import { computeAxisRange, type PlotRect, type ValueRange } from "../../office-chart-axes.js";
import type {
  ChartCartesianPlan,
  ChartLinePoint,
  IndexedChartSeries,
} from "../../office-chart-geometry.js";
import { resolveSeriesColor } from "../../office-chart-legend.js";
import type { OoxmlChart, OoxmlChartAxis, OoxmlChartSeries } from "../../office-chart-parser.js";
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

export interface ScatterXGroup {
  axis?: OoxmlChartAxis;
  items: IndexedChartSeries[];
  range: ValueRange;
}

function resolveScatterXRange(
  axis: OoxmlChartAxis | undefined,
  items: readonly IndexedChartSeries[],
): ValueRange | undefined {
  if (!items.length) return undefined;
  const input = items.map(({ series }) => ({
    ...series,
    seriesType: "line" as const,
    values: series.xValues ?? [],
  }));
  return computeAxisRange(input, false, false, "line", axis);
}

function resolveScatterXGroups(
  chart: OoxmlChart,
  items: readonly IndexedChartSeries[],
): ScatterXGroup[] | undefined {
  if (!chart.scatterXAxes) return undefined;
  const byId = new Map<string | undefined, IndexedChartSeries[]>();
  for (const item of items) {
    const id = item.series.scatterXId;
    const current = byId.get(id);
    if (current) current.push(item);
    else byId.set(id, [item]);
  }
  return Array.from(byId, ([id, entries]) => {
    const axis = id ? chart.scatterXAxes?.get(id) : undefined;
    const range = resolveScatterXRange(axis, entries);
    return range ? [{ axis, items: entries, range }] : [];
  }).flat();
}

export function resolveScatterPlan(chart: OoxmlChart, indexed: readonly IndexedChartSeries[]) {
  const items = indexed.filter(({ series }) => (series.seriesType ?? chart.type) === "scatter");
  const scatterXGroups = resolveScatterXGroups(chart, items);
  const scatterXRange =
    scatterXGroups?.[0]?.range ?? resolveScatterXRange(chart.scatterXAxis, items);
  if (!scatterXRange) return {};
  return {
    scatterXRange,
    ...(scatterXGroups?.length ? { scatterXGroups } : {}),
    primaryScatters: items.filter(({ series }) => series.axis !== "secondary"),
    secondaryScatters: items.filter(({ series }) => series.axis === "secondary"),
  };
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
  axis: OoxmlChartAxis | undefined,
  top: boolean,
  offset = 0,
): void {
  if (axis?.deleted) return;
  const baseline = top ? plot.y - offset : plot.y + plot.h;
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

function drawScatterAxesGroup(
  ctx: CanvasRenderingContext2D,
  plan: ChartCartesianPlan,
  group: ScatterXGroup,
  plot: PlotRect,
): void {
  const primary = group.items.filter(({ series }) => series.axis !== "secondary");
  drawScatterGroup(ctx, primary, group.range, plan.primaryRange, plot);
  if (plan.secondaryRange) {
    const secondary = group.items.filter(({ series }) => series.axis === "secondary");
    drawScatterGroup(ctx, secondary, group.range, plan.secondaryRange, plot);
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
  const groups = plan.scatterXGroups;
  if (groups) {
    for (const [i, group] of groups.entries()) {
      const topIndex = chart.type === "scatter" ? i - 1 : i;
      drawScatterXAxis(ctx, chart, plot, group.range, group.axis, topIndex >= 0, topIndex * 14);
    }
  } else {
    drawScatterXAxis(ctx, chart, plot, x, chart.scatterXAxis, chart.type !== "scatter");
  }
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  if (groups) {
    for (const group of groups) drawScatterAxesGroup(ctx, plan, group, plot);
  } else {
    drawScatterGroup(ctx, plan.primaryScatters ?? [], x, plan.primaryRange, plot);
    if (plan.secondaryRange)
      drawScatterGroup(ctx, plan.secondaryScatters ?? [], x, plan.secondaryRange, plot);
  }
  ctx.restore();
}
