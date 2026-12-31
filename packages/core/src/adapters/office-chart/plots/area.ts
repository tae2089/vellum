import type { AxisDrawOptions, PlotRect, ValueRange } from "../../office-chart-axes.js";
import type { ChartCartesianPlan, IndexedChartSeries } from "../../office-chart-geometry.js";
import { resolveSeriesColor } from "../../office-chart-legend.js";
import { categoryPointX, valueAxisCoordinate } from "../axis-crossing.js";

function percentTotals(items: readonly IndexedChartSeries[]): number[] {
  const totals: number[] = [];
  for (const { series } of items) {
    if (series.areaGrouping !== "percentStacked") continue;
    for (const [i, v] of series.values.entries()) {
      if (Number.isFinite(v)) totals[i] = (totals[i] ?? 0) + Math.abs(v);
    }
  }
  return totals;
}

export function prepareAreaSeries(items: readonly IndexedChartSeries[]): IndexedChartSeries[] {
  const totals = percentTotals(items);
  const runningTotals = new Map<string, number[]>();
  return items.map((item) => {
    const grouping = item.series.areaGrouping;
    if (!grouping || grouping === "standard") return item;
    // Unlike bars, areas are continuous bands: a negative value lowers the same running total.
    const running = runningTotals.get(grouping) ?? [];
    runningTotals.set(grouping, running);
    const areaBaseValues: number[] = [];
    const plotValues = item.series.values.map((raw, i) => {
      if (!Number.isFinite(raw)) return NaN;
      const v = grouping === "percentStacked" ? (raw / (totals[i] || 1)) * 100 : raw;
      const start = running[i] ?? 0;
      areaBaseValues[i] = start;
      running[i] = start + v;
      return start + v;
    });
    return { ...item, plotValues, areaBaseValues };
  });
}

type AreaPoint = { x: number; y: number; base: number };

function fillBand(ctx: CanvasRenderingContext2D, band: readonly AreaPoint[]): void {
  const first = band[0];
  if (!first || band.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (const point of band.slice(1)) ctx.lineTo(point.x, point.y);
  for (let i = band.length - 1; i >= 0; i--) {
    const point = band[i];
    if (point) ctx.lineTo(point.x, point.base);
  }
  ctx.closePath();
  ctx.fill();
}

function paintArea(
  ctx: CanvasRenderingContext2D,
  item: IndexedChartSeries,
  range: ValueRange,
  plot: PlotRect,
  count: number,
  mid: boolean,
  reversed: boolean,
): void {
  if (item.series.noFill) return;
  ctx.fillStyle = resolveSeriesColor(item.series, item.colorIndex);
  const values = item.plotValues ?? item.series.values;
  let band: AreaPoint[] = [];
  for (const [i, v] of values.entries()) {
    if (!Number.isFinite(v) || (range.logBase && v <= 0)) {
      fillBand(ctx, band);
      band = [];
      continue;
    }
    const base = Math.max(range.minVal, Math.min(range.maxVal, item.areaBaseValues?.[i] ?? 0));
    band.push({
      x: categoryPointX(plot, i, count, mid, reversed),
      y: valueAxisCoordinate(plot, range, v, false),
      base: valueAxisCoordinate(plot, range, base, false),
    });
  }
  fillBand(ctx, band);
}

export function drawAreaPlots(
  ctx: CanvasRenderingContext2D,
  items: readonly IndexedChartSeries[],
  range: ValueRange,
  plot: PlotRect,
  categoryCount: number,
  mid: boolean,
  reversed: boolean,
): void {
  if (!items.length) return;
  const count = Math.max(
    categoryCount,
    ...items.map(({ series }) => Math.max(series.categories.length, series.values.length)),
  );
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  for (const item of items) paintArea(ctx, item, range, plot, count, mid, reversed);
  ctx.restore();
}

export function drawChartAreas(
  ctx: CanvasRenderingContext2D,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  count: number,
  axis: AxisDrawOptions,
): void {
  const mid = axis.midCategory === true;
  const reversed = axis.categoryOrientation === "maxMin";
  drawAreaPlots(ctx, plan.primaryAreas ?? [], plan.primaryRange, plot, count, mid, reversed);
  if (plan.secondaryRange)
    drawAreaPlots(ctx, plan.secondaryAreas ?? [], plan.secondaryRange, plot, count, mid, reversed);
}
