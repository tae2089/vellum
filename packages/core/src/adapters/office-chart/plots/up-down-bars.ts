import type { AxisDrawOptions, PlotRect, ValueRange } from "../../office-chart-axes.js";
import { extractSolidFillHex } from "../../office-chart-format.js";
import type { ChartCartesianPlan, IndexedChartSeries } from "../../office-chart-geometry.js";
import type { OoxmlChart, OoxmlChartSeries } from "../../office-chart-parser.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { categoryPointX, valueAxisCoordinate } from "../axis-crossing.js";
import {
  type ChartFancyPaint,
  type ChartOutline,
  chartFancyPaintStyle,
  readChartFancyPaint,
  readChartOutline,
} from "../chart-frame.js";
import { parseUnsignedChartVal } from "../series-order.js";

interface BarPaint {
  fill?: string;
  fancy?: ChartFancyPaint;
  outline?: ChartOutline;
}
export interface ChartUpDownBars {
  widthRatio: number;
  up: BarPaint;
  down: BarPaint;
}

function readBarPaint(xml: string, fallback: string): BarPaint {
  const shape = matchBalancedTags(xml, ["c:spPr"])[0]?.body ?? "";
  const fill = matchBalancedTags(shape, ["a:solidFill", "a:noFill", "a:ln"]).find(
    ({ tag }) => tag !== "a:ln",
  );
  const color =
    fill?.tag === "a:noFill" ? undefined : (extractSolidFillHex(fill?.full ?? "") ?? fallback);
  const outline = readChartOutline(shape);
  const fancy = readChartFancyPaint(shape);
  return {
    ...(color ? { fill: color } : {}),
    ...(outline ? { outline } : {}),
    ...(fancy ? { fancy } : {}),
  };
}

export function parseUpDownBars(plot: string): ChartUpDownBars | undefined {
  const bars = matchBalancedTags(plot, ["c:ser", "c:upDownBars"]).find(
    ({ tag }) => tag === "c:upDownBars",
  );
  if (!bars) return undefined;
  const width =
    parseUnsignedChartVal(matchBalancedTags(bars.body, ["c:gapWidth"])[0]?.attrs ?? "") ?? 150;
  return {
    widthRatio: 100 / (100 + Math.min(width, 500)),
    up: readBarPaint(matchBalancedTags(bars.body, ["c:upBars"])[0]?.body ?? "", "#ffffff"),
    down: readBarPaint(matchBalancedTags(bars.body, ["c:downBars"])[0]?.body ?? "", "#475569"),
  };
}

export function resolveChartUpDownTheme(
  chart: OoxmlChart,
  theme: ReadonlyMap<string, string>,
): OoxmlChart {
  if (
    !theme.size ||
    !chart.series.some(({ upDownBars }) => upDownBars?.up.fancy || upDownBars?.down.fancy)
  )
    return chart;
  const cache = new Map<ChartUpDownBars, ChartUpDownBars>();
  const resolve = (bar: BarPaint): BarPaint =>
    bar.fancy ? { ...bar, fancy: readChartFancyPaint(bar.fancy.xml, theme) } : bar;
  return {
    ...chart,
    series: chart.series.map((item) => {
      const bars = item.upDownBars;
      if (!bars) return item;
      const themed = cache.get(bars) ?? { ...bars, up: resolve(bars.up), down: resolve(bars.down) };
      cache.set(bars, themed);
      return { ...item, upDownBars: themed };
    }),
  };
}

function byUpDownPlot<T>(
  items: readonly T[],
  seriesOf: (item: T) => OoxmlChartSeries,
): Map<ChartUpDownBars, T[]> {
  const groups = new Map<ChartUpDownBars, T[]>();
  for (const item of items) {
    const key = seriesOf(item).upDownBars;
    if (!key) continue;
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export function hasRenderableUpDownBars(series: readonly OoxmlChartSeries[]): boolean {
  for (const group of byUpDownPlot(series, (item) => item).values()) {
    const first = group[0];
    const last = group.at(-1);
    if (
      first &&
      last &&
      first !== last &&
      first.values.some((v, i) => Number.isFinite(v) && Number.isFinite(last.values[i]))
    )
      return true;
  }
  return false;
}

function drawBar(
  ctx: CanvasRenderingContext2D,
  paint: BarPaint,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (paint.fill) {
    ctx.fillStyle = chartFancyPaintStyle(
      ctx,
      { x, y, width: w, height: h },
      paint.fancy,
      paint.fill,
    );
    ctx.fillRect(x, y, w, h);
  }
  if (paint.outline?.noStroke || paint.outline?.strokeWidth === 0) return;
  ctx.strokeStyle = paint.outline?.strokeColor ?? "#64748b";
  ctx.lineWidth = paint.outline?.strokeWidth ?? 1;
  ctx.strokeRect(x, y, w, h);
}

function drawGroup(
  ctx: CanvasRenderingContext2D,
  paint: ChartUpDownBars,
  items: readonly IndexedChartSeries[],
  range: ValueRange,
  plot: PlotRect,
  count: number,
  axis: AxisDrawOptions,
): void {
  const first = items[0];
  const last = items.at(-1);
  if (!first || !last || first === last) return;
  const values = first.plotValues ?? first.series.values;
  const other = last.plotValues ?? last.series.values;
  const slots = Math.max(count, values.length, other.length);
  const w = (plot.w / Math.max(1, slots - (axis.midCategory ? 1 : 0))) * paint.widthRatio;
  for (const [i, start] of values.entries()) {
    const end = other[i];
    if (end === undefined || !Number.isFinite(start) || !Number.isFinite(end) || start === end)
      continue;
    const a = valueAxisCoordinate(plot, range, start, false);
    const b = valueAxisCoordinate(plot, range, end, false);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const cx = categoryPointX(
      plot,
      i,
      slots,
      axis.midCategory,
      axis.categoryOrientation === "maxMin",
    );
    drawBar(
      ctx,
      end > start ? paint.up : paint.down,
      cx - w / 2,
      Math.min(a, b),
      w,
      Math.abs(a - b),
    );
  }
}

export function drawChartUpDownBars(
  ctx: CanvasRenderingContext2D,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  count: number,
  axis: AxisDrawOptions,
): void {
  if (plan.horizontal) return;
  const primary = byUpDownPlot(plan.primaryLines, ({ series }) => series);
  const secondary = byUpDownPlot(plan.secondaryLines, ({ series }) => series);
  if (!primary.size && !secondary.size) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  for (const [style, series] of primary)
    drawGroup(ctx, style, series, plan.primaryRange, plot, count, axis);
  if (plan.secondaryRange) {
    for (const [style, series] of secondary)
      drawGroup(ctx, style, series, plan.secondaryRange, plot, count, axis);
  }
  ctx.restore();
}
