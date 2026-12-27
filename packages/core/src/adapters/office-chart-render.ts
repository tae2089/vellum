import {
  categoryAbsSum,
  computeAxisRange,
  drawHorizontalAxes,
  drawVerticalAxes,
  isHorizontalBar,
  isStackedGrouping,
  type PlotRect,
  type ValueRange,
} from "./office-chart-axes.js";
import type { OoxmlChart, OoxmlChartSeries } from "./office-chart-parser.js";

const CHART_PALETTE = ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"];

interface IndexedSeries {
  series: OoxmlChartSeries;
  colorIndex: number;
}

function drawLegend(
  ctx: CanvasRenderingContext2D,
  series: readonly OoxmlChartSeries[],
  x: number,
  y: number,
  w: number,
): void {
  if (series.length === 0) return;
  let cx = x;
  ctx.font = "400 9px system-ui, sans-serif";
  ctx.textAlign = "left";
  for (let i = 0; i < series.length && cx < x + w - 20; i++) {
    const color = CHART_PALETTE[i % CHART_PALETTE.length] ?? "#2563eb";
    const label = (series[i]?.name ?? `S${i + 1}`).slice(0, 14);
    ctx.fillStyle = color;
    ctx.fillRect(cx, y - 7, 7, 7);
    ctx.fillStyle = "#334155";
    ctx.fillText(label, cx + 10, y);
    cx += 18 + label.length * 5.2;
  }
}

function normalizeBarVal(raw: number, percentStacked: boolean, absSum: number): number | null {
  if (!Number.isFinite(raw)) return null;
  if (!percentStacked) return raw;
  return absSum > 0 ? (raw / absSum) * 100 : null;
}

function drawSingleBarRect(
  ctx: CanvasRenderingContext2D,
  colorIndex: number,
  horizontal: boolean,
  primaryCoord: number,
  thickness: number,
  span: number,
  zeroPos: number,
  plotSpan: number,
  acc: number,
  normVal: number,
): void {
  const len = (Math.abs(normVal) / span) * plotSpan;
  ctx.fillStyle = CHART_PALETTE[colorIndex % CHART_PALETTE.length] ?? "#2563eb";
  if (horizontal) {
    const bx =
      normVal >= 0 ? zeroPos + (acc / span) * plotSpan : zeroPos - (acc / span) * plotSpan - len;
    ctx.fillRect(bx, primaryCoord, len, thickness);
    return;
  }
  const by =
    normVal >= 0 ? zeroPos - (acc / span) * plotSpan - len : zeroPos + (acc / span) * plotSpan;
  ctx.fillRect(primaryCoord, by, thickness, len);
}

interface BarGroupLayout {
  horizontal: boolean;
  stacked: boolean;
  percentStacked: boolean;
  span: number;
  axisLen: number;
  catStart: number;
  groupSize: number;
  barThickness: number;
  zeroPos: number;
}

function barOffsetCoord(layout: BarGroupLayout, catIdx: number, seriesIdx: number): number {
  const base = layout.catStart + catIdx * layout.groupSize;
  return layout.stacked
    ? base + layout.groupSize * 0.18
    : base + layout.groupSize * 0.14 + seriesIdx * layout.barThickness;
}

function renderBarCategory(
  ctx: CanvasRenderingContext2D,
  items: readonly IndexedSeries[],
  catIdx: number,
  absSum: number,
  layout: BarGroupLayout,
): void {
  let posAcc = 0;
  let negAcc = 0;
  for (let s = 0; s < items.length; s++) {
    const item = items[s];
    const raw = item?.series.values[catIdx];
    if (!item || raw === undefined) continue;
    const norm = normalizeBarVal(raw, layout.percentStacked, absSum);
    if (norm === null) continue;
    const isPos = norm >= 0;
    const acc = layout.stacked ? (isPos ? posAcc : Math.abs(negAcc)) : 0;
    drawSingleBarRect(
      ctx,
      item.colorIndex,
      layout.horizontal,
      barOffsetCoord(layout, catIdx, s),
      layout.barThickness,
      layout.span,
      layout.zeroPos,
      layout.axisLen,
      acc,
      norm,
    );
    if (!layout.stacked) continue;
    if (isPos) posAcc += norm;
    else negAcc += norm;
  }
}

function renderBarGroup(
  ctx: CanvasRenderingContext2D,
  items: readonly IndexedSeries[],
  range: ValueRange,
  plot: PlotRect,
  horizontal: boolean,
  stacked: boolean,
  percentStacked: boolean,
): void {
  if (items.length === 0) return;
  const rawSeries = items.map((item) => item.series);
  const span = range.maxVal - range.minVal;
  const catLen = horizontal ? plot.h : plot.w;
  const count = Math.max(1, ...rawSeries.map((s) => s.values.length));
  const groupSize = catLen / count;
  const layout: BarGroupLayout = {
    horizontal,
    stacked,
    percentStacked,
    span,
    axisLen: horizontal ? plot.w : plot.h,
    catStart: horizontal ? plot.y : plot.x,
    groupSize,
    barThickness: stacked
      ? Math.max(2, groupSize * 0.64)
      : Math.max(2, (groupSize * 0.72) / items.length),
    zeroPos: horizontal
      ? plot.x + (-range.minVal / span) * plot.w
      : plot.y + (range.maxVal / span) * plot.h,
  };
  for (let i = 0; i < count; i++) {
    const absSum = percentStacked ? categoryAbsSum(rawSeries, i) : 1;
    renderBarCategory(ctx, items, i, absSum, layout);
  }
}

function strokeSeriesLine(
  ctx: CanvasRenderingContext2D,
  item: IndexedSeries,
  range: ValueRange,
  plot: PlotRect,
  alignToBarCenters: boolean,
): void {
  const values = item.series.values;
  if (values.length === 0) return;
  const span = range.maxVal - range.minVal;
  const stepX = alignToBarCenters
    ? plot.w / values.length
    : values.length > 1
      ? plot.w / (values.length - 1)
      : 0;
  ctx.strokeStyle = CHART_PALETTE[item.colorIndex % CHART_PALETTE.length] ?? "#2563eb";
  ctx.lineWidth = 2;
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === undefined || !Number.isFinite(v)) {
      started = false;
      continue;
    }
    const px = alignToBarCenters ? plot.x + (i + 0.5) * stepX : plot.x + i * stepX;
    const py = plot.y + ((range.maxVal - v) / span) * plot.h;
    if (!started) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
    started = true;
  }
  ctx.stroke();
}

function renderLineGroup(
  ctx: CanvasRenderingContext2D,
  items: readonly IndexedSeries[],
  range: ValueRange,
  plot: PlotRect,
  alignToBarCenters: boolean,
): void {
  for (const item of items) {
    strokeSeriesLine(ctx, item, range, plot, alignToBarCenters);
  }
}

function renderPieSeries(ctx: CanvasRenderingContext2D, chart: OoxmlChart, plot: PlotRect): void {
  const values = (chart.series[0]?.values ?? []).map((v) =>
    Number.isFinite(v) ? Math.max(0, v) : 0,
  );
  const total = values.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return;
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const radius = Math.max(8, Math.min(plot.w, plot.h) / 2 - 4);
  let angle = -Math.PI / 2;
  for (let i = 0; i < values.length; i++) {
    const slice = (Math.max(0, values[i] ?? 0) / total) * Math.PI * 2;
    ctx.fillStyle = CHART_PALETTE[i % CHART_PALETTE.length] ?? "#2563eb";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, angle, angle + slice);
    ctx.closePath();
    ctx.fill();
    angle += slice;
  }
}

function drawUnsupportedChart(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  ctx.fillStyle = "#64748b";
  ctx.font = "500 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  const label =
    chart.unsupportedType === "limitExceeded"
      ? "Chart skipped (data limit exceeded)"
      : chart.unsupportedType
        ? `Unsupported chart (${chart.unsupportedType})`
        : "Unsupported chart";
  ctx.fillText(label, plot.x + plot.w / 2, plot.y + plot.h / 2);
  ctx.textAlign = "left";
}

function renderCartesianPlot(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  const horizontal = isHorizontalBar(chart);
  const percentStacked = chart.grouping === "percentStacked";
  const stacked = isStackedGrouping(chart.grouping);
  const indexed: IndexedSeries[] = chart.series.map((series, colorIndex) => ({
    series,
    colorIndex,
  }));
  const primary = indexed.filter((it) => it.series.axis !== "secondary");
  const secondary = indexed.filter((it) => it.series.axis === "secondary");
  const primarySeries = primary.length > 0 ? primary.map((it) => it.series) : chart.series;
  const primaryRange = computeAxisRange(primarySeries, stacked, percentStacked, chart.type);
  const secondaryRange =
    secondary.length > 0
      ? computeAxisRange(
          secondary.map((it) => it.series),
          stacked,
          percentStacked,
          chart.type,
        )
      : null;
  const cats = chart.series.find((s) => s.categories.length > 0)?.categories ?? [];

  if (horizontal) {
    drawHorizontalAxes(ctx, cats, primaryRange, percentStacked, plot);
  } else {
    drawVerticalAxes(ctx, cats, primaryRange, secondaryRange, percentStacked, plot);
  }

  const pBars = primary.filter((it) => (it.series.seriesType ?? chart.type) === "bar");
  const sBars = secondary.filter((it) => (it.series.seriesType ?? chart.type) === "bar");
  const pLines = primary.filter((it) => (it.series.seriesType ?? chart.type) === "line");
  const sLines = secondary.filter((it) => (it.series.seriesType ?? chart.type) === "line");
  const hasAnyBars = pBars.length > 0 || sBars.length > 0;

  renderBarGroup(ctx, pBars, primaryRange, plot, horizontal, stacked, percentStacked);
  if (secondaryRange) {
    renderBarGroup(ctx, sBars, secondaryRange, plot, horizontal, stacked, percentStacked);
  }
  if (!horizontal) {
    const fallbackLines =
      !hasAnyBars && pLines.length === 0 && sLines.length === 0 && chart.type === "line"
        ? primary
        : pLines;
    renderLineGroup(ctx, fallbackLines, primaryRange, plot, hasAnyBars);
    if (secondaryRange) {
      renderLineGroup(ctx, sLines, secondaryRange, plot, hasAnyBars);
    }
  }
}

/** Renders a parsed OOXML chart onto a 2D Canvas with horizontal/stacked bars, secondary axis ticks, legend, and combo support (#1027, #1390, #1473, #1599). */
export function renderOoxmlChartToCanvas(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  bounds: { x: number; y: number; width: number; height: number },
): void {
  const padTop = chart.title ? 24 : 12;
  const hasLegend = chart.type !== "unsupported" && chart.series.length > 0;
  const isBoxedPlot = chart.type !== "pie" && chart.type !== "unsupported";
  const horizontal = isHorizontalBar(chart);
  const hasSecondary =
    !horizontal &&
    Boolean(chart.hasSecondaryAxis || chart.series.some((s) => s.axis === "secondary"));
  const padBot = isBoxedPlot ? (hasLegend ? 38 : 24) : 16;
  const padLeft = isBoxedPlot ? (horizontal ? 52 : 36) : 16;
  const padRight = isBoxedPlot && hasSecondary ? 38 : 14;
  const plot: PlotRect = {
    x: bounds.x + padLeft,
    y: bounds.y + padTop,
    w: Math.max(20, bounds.width - padLeft - padRight),
    h: Math.max(20, bounds.height - padTop - padBot),
  };

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
  if (chart.title) {
    ctx.fillStyle = "#0f172a";
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(chart.title, bounds.x + bounds.width / 2, bounds.y + 15);
    ctx.textAlign = "left";
  }

  if (chart.type === "unsupported") drawUnsupportedChart(ctx, chart, plot);
  else if (chart.type === "pie") renderPieSeries(ctx, chart, plot);
  else renderCartesianPlot(ctx, chart, plot);
  if (hasLegend) drawLegend(ctx, chart.series, plot.x, bounds.y + bounds.height - 6, plot.w);
  ctx.restore();
}
