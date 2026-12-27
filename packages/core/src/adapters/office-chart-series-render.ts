import {
  categoryAbsSum,
  categoryCenterX,
  type PlotRect,
  type ValueRange,
} from "./office-chart-axes.js";
import { formatChartNumber } from "./office-chart-format.js";
import { resolvePointColor, resolveSeriesColor } from "./office-chart-legend.js";
import type { OoxmlChart, OoxmlChartSeries } from "./office-chart-parser.js";

export interface IndexedSeries {
  series: OoxmlChartSeries;
  colorIndex: number;
}

interface BarGroupLayout {
  horizontal: boolean;
  stacked: boolean;
  percentStacked: boolean;
  baseVal: number;
  span: number;
  axisStart: number;
  axisLen: number;
  catStart: number;
  groupSize: number;
  barThickness: number;
  basePos: number;
  valFmt?: string;
}

function isLightHex(hex: string): boolean {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return false;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b >= 155;
}

function normalizeBarVal(raw: number, percentStacked: boolean, absSum: number): number | null {
  if (!Number.isFinite(raw)) return null;
  if (!percentStacked) return raw;
  return absSum > 0 ? (raw / absSum) * 100 : null;
}

function barOffsetCoord(layout: BarGroupLayout, catIdx: number, seriesIdx: number): number {
  const base = layout.catStart + catIdx * layout.groupSize;
  return layout.stacked
    ? base + layout.groupSize * 0.18
    : base + layout.groupSize * 0.14 + seriesIdx * layout.barThickness;
}

function drawHorizontalBarLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  layout: BarGroupLayout,
  primaryCoord: number,
  barStart: number,
  barEnd: number,
  isPos: boolean,
): void {
  ctx.textBaseline = "middle";
  const cy = primaryCoord + layout.barThickness / 2;
  const edge = isPos ? barEnd : barStart;
  const nearEdge = isPos && edge > layout.axisStart + layout.axisLen - 22;
  if (!isPos) {
    ctx.textAlign = "right";
    ctx.fillText(label, edge - 3, cy);
    return;
  }
  ctx.textAlign = nearEdge ? "right" : "left";
  if (nearEdge) ctx.fillStyle = "#ffffff";
  ctx.fillText(label, edge + (nearEdge ? -3 : 3), cy);
}

function drawBarDataLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  layout: BarGroupLayout,
  primaryCoord: number,
  barStart: number,
  barEnd: number,
  isPos: boolean,
): void {
  ctx.save();
  ctx.fillStyle = "#0f172a";
  ctx.font = "500 8px system-ui, sans-serif";
  if (layout.horizontal) {
    drawHorizontalBarLabel(ctx, label, layout, primaryCoord, barStart, barEnd, isPos);
  } else {
    ctx.textAlign = "center";
    const cx = primaryCoord + layout.barThickness / 2;
    const minY = layout.axisStart + 8;
    const maxY = layout.axisStart + layout.axisLen - 3;
    const rawY = isPos ? barStart - 3 : barEnd + 9;
    ctx.fillText(label, cx, Math.max(minY, Math.min(maxY, rawY)));
  }
  ctx.restore();
}

function drawSingleBarRect(
  ctx: CanvasRenderingContext2D,
  color: string,
  layout: BarGroupLayout,
  primaryCoord: number,
  acc: number,
  normVal: number,
  rawVal: number,
  showVal: boolean,
): void {
  const { horizontal, stacked, span, axisStart, axisLen, baseVal, basePos, barThickness } = layout;
  const effDelta = stacked ? normVal : normVal - baseVal;
  const isPos = stacked ? normVal >= 0 : effDelta >= 0;
  const rawLen = (Math.abs(effDelta) / span) * axisLen;
  const offset = (acc / span) * axisLen;
  ctx.fillStyle = color;

  const rawStart = horizontal
    ? isPos
      ? basePos + offset
      : basePos - offset - rawLen
    : isPos
      ? basePos - offset - rawLen
      : basePos + offset;
  const clampedStart = Math.max(axisStart, Math.min(axisStart + axisLen, rawStart));
  const clampedEnd = Math.max(axisStart, Math.min(axisStart + axisLen, rawStart + rawLen));
  const size = Math.max(0, clampedEnd - clampedStart);

  if (horizontal) ctx.fillRect(clampedStart, primaryCoord, size, barThickness);
  else ctx.fillRect(primaryCoord, clampedStart, barThickness, size);

  if (showVal) {
    const label = formatChartNumber(layout.percentStacked ? normVal : rawVal, layout.valFmt, {
      percentStacked: layout.percentStacked,
    });
    drawBarDataLabel(ctx, label, layout, primaryCoord, clampedStart, clampedEnd, isPos);
  }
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
    const color =
      item.series.pointColors?.[catIdx] ?? resolveSeriesColor(item.series, item.colorIndex);
    drawSingleBarRect(
      ctx,
      color,
      layout,
      barOffsetCoord(layout, catIdx, s),
      acc,
      norm,
      raw,
      Boolean(item.series.showVal),
    );
    if (!layout.stacked) continue;
    if (isPos) posAcc += norm;
    else negAcc += norm;
  }
}

/** Renders clustered, stacked, percentStacked, vertical, or horizontal bars with optional data labels. */
export function renderBarGroup(
  ctx: CanvasRenderingContext2D,
  items: readonly IndexedSeries[],
  range: ValueRange,
  plot: PlotRect,
  horizontal: boolean,
  stacked: boolean,
  percentStacked: boolean,
  valFmt?: string,
): void {
  if (items.length === 0) return;
  const rawSeries = items.map((item) => item.series);
  const span = range.maxVal - range.minVal;
  const catLen = horizontal ? plot.h : plot.w;
  const count = Math.max(1, ...rawSeries.map((s) => s.values.length));
  const groupSize = catLen / count;
  const baseVal = stacked ? 0 : Math.max(range.minVal, Math.min(range.maxVal, 0));
  const basePos = horizontal
    ? plot.x + ((baseVal - range.minVal) / span) * plot.w
    : plot.y + ((range.maxVal - baseVal) / span) * plot.h;
  const layout: BarGroupLayout = {
    horizontal,
    stacked,
    percentStacked,
    baseVal,
    span,
    axisStart: horizontal ? plot.x : plot.y,
    axisLen: horizontal ? plot.w : plot.h,
    catStart: horizontal ? plot.y : plot.x,
    groupSize,
    barThickness: stacked
      ? Math.max(2, groupSize * 0.64)
      : Math.max(2, (groupSize * 0.72) / items.length),
    basePos,
    ...(valFmt ? { valFmt } : {}),
  };
  for (let i = 0; i < count; i++) {
    const absSum = percentStacked ? categoryAbsSum(rawSeries, i) : 1;
    renderBarCategory(ctx, items, i, absSum, layout);
  }
}

/** Strokes a line series with points aligned to category slot centers (#1602), markers, and optional data labels. */
export function strokeSeriesLine(
  ctx: CanvasRenderingContext2D,
  item: IndexedSeries,
  range: ValueRange,
  plot: PlotRect,
  catCount: number,
  drawMarkers: boolean,
  valFmt?: string,
): void {
  const values = item.series.values;
  if (values.length === 0) return;
  const span = range.maxVal - range.minVal;
  const slotCount = Math.max(values.length, catCount);
  const color = resolveSeriesColor(item.series, item.colorIndex);
  const points: Array<{ x: number; y: number; v: number }> = [];
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === undefined || !Number.isFinite(v)) {
      started = false;
      continue;
    }
    const px = categoryCenterX(plot, i, slotCount);
    const py = plot.y + ((range.maxVal - v) / span) * plot.h;
    points.push({ x: px, y: py, v });
    if (!started) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
    started = true;
  }
  ctx.stroke();

  if (drawMarkers && typeof ctx.arc === "function") {
    ctx.fillStyle = color;
    for (const pt of points) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (item.series.showVal) {
    ctx.save();
    ctx.fillStyle = "#0f172a";
    ctx.font = "500 8px system-ui, sans-serif";
    ctx.textAlign = "center";
    for (const pt of points) {
      const aboveY = pt.y - 8;
      const ly =
        aboveY < plot.y + 4
          ? Math.min(plot.y + plot.h - 2, pt.y + 13)
          : Math.min(plot.y + plot.h - 2, aboveY);
      ctx.fillText(formatChartNumber(pt.v, valFmt), pt.x, ly);
    }
    ctx.restore();
  }
}

/** Renders a pie chart honoring per-slice `c:dPt` colors and optional `showVal` slice labels (#1600). */
export function renderPieSeries(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  const series = chart.series[0];
  const rawValues = series?.values ?? [];
  const values = rawValues.map((v) => (Number.isFinite(v) ? Math.max(0, v) : 0));
  const total = values.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return;
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const radius = Math.max(8, Math.min(plot.w, plot.h) / 2 - 4);
  const labelEntries: Array<{ angle: number; label: string; light: boolean }> = [];
  let angle = -Math.PI / 2;
  for (let i = 0; i < values.length; i++) {
    const val = Math.max(0, values[i] ?? 0);
    const slice = (val / total) * Math.PI * 2;
    const color = resolvePointColor(series, i);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, angle, angle + slice);
    ctx.closePath();
    ctx.fill();
    if (series?.showVal && slice >= 0.18) {
      labelEntries.push({
        angle: angle + slice / 2,
        label: formatChartNumber(rawValues[i] ?? val, series.valueFormatCode),
        light: isLightHex(color),
      });
    }
    angle += slice;
  }
  if (labelEntries.length > 0) {
    ctx.save();
    ctx.font = "600 9px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const entry of labelEntries) {
      const lx = cx + Math.cos(entry.angle) * radius * 0.62;
      const ly = cy + Math.sin(entry.angle) * radius * 0.62;
      ctx.fillStyle = entry.light ? "#0f172a" : "#ffffff";
      ctx.fillText(entry.label, lx, ly);
    }
    ctx.restore();
  }
}
