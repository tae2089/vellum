import type { PlotRect, ValueRange } from "./office-chart-axes.js";
import type { BarGeometryOptions } from "./office-chart-bar-geometry.js";
import { estimateTextWidth, formatChartNumber } from "./office-chart-format.js";
import {
  type ChartBarRect,
  computeBarGroupGeometry,
  computeLineSegments,
  computePieGeometry,
  type IndexedChartSeries,
  isLightHex,
} from "./office-chart-geometry.js";
import { resolveSeriesColor } from "./office-chart-legend.js";
import type { OoxmlChart } from "./office-chart-parser.js";

export type IndexedSeries = IndexedChartSeries;

function drawHorizontalBarLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  bar: ChartBarRect,
): void {
  ctx.textBaseline = "middle";
  const cy = bar.primaryCoord + bar.barThickness / 2;
  const edge = bar.isPos ? bar.barEnd : bar.barStart;
  const nearEdge = bar.isPos && edge > bar.axisStart + bar.axisLen - 22;
  if (!bar.isPos) {
    const labelWidth = estimateTextWidth(label, 8, ctx);
    if (edge - 3 - labelWidth >= bar.axisStart) {
      ctx.textAlign = "right";
      ctx.fillText(label, edge - 3, cy);
      return;
    }
    ctx.textAlign = "left";
    const fitsInside = labelWidth + 6 <= bar.barEnd - bar.barStart;
    if (fitsInside && !isLightHex(bar.color)) ctx.fillStyle = "#ffffff";
    ctx.fillText(label, (fitsInside ? bar.barStart : bar.barEnd) + 3, cy);
    return;
  }
  ctx.textAlign = nearEdge ? "right" : "left";
  if (nearEdge) ctx.fillStyle = "#ffffff";
  ctx.fillText(label, edge + (nearEdge ? -3 : 3), cy);
}

function drawBarDataLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  bar: ChartBarRect,
  horizontal: boolean,
): void {
  ctx.save();
  ctx.fillStyle = "#0f172a";
  ctx.font = "500 8px system-ui, sans-serif";
  if (horizontal) {
    drawHorizontalBarLabel(ctx, label, bar);
  } else {
    ctx.textAlign = "center";
    const cx = bar.primaryCoord + bar.barThickness / 2;
    const minY = bar.axisStart + 8;
    const maxY = bar.axisStart + bar.axisLen - 3;
    const rawY = bar.isPos ? bar.barStart - 3 : bar.barEnd + 9;
    ctx.fillText(label, cx, Math.max(minY, Math.min(maxY, rawY)));
  }
  ctx.restore();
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
  options?: BarGeometryOptions,
): void {
  if (items.length === 0) return;
  const { bars } = computeBarGroupGeometry(
    items,
    range,
    plot,
    horizontal,
    stacked,
    percentStacked,
    options,
  );
  for (const bar of bars) {
    if (!bar.noFill) {
      ctx.fillStyle = bar.color;
      ctx.fillRect(bar.x, bar.y, bar.w, bar.h);
    }
    if (bar.showVal) {
      const label = formatChartNumber(percentStacked ? bar.normVal : bar.rawVal, valFmt, {
        percentStacked,
      });
      drawBarDataLabel(ctx, label, bar, horizontal);
    }
  }
}

function drawLineMarkers(
  ctx: CanvasRenderingContext2D,
  points: readonly { x: number; y: number }[],
  color: string,
): void {
  ctx.fillStyle = color;
  for (const pt of points) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawLineDataLabels(
  ctx: CanvasRenderingContext2D,
  points: readonly { x: number; y: number; v: number }[],
  plot: PlotRect,
  valFmt?: string,
): void {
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

/** Strokes a line series with points aligned to category slot centers (#1602), markers, and optional data labels. */
export function strokeSeriesLine(
  ctx: CanvasRenderingContext2D,
  item: IndexedSeries,
  range: ValueRange,
  plot: PlotRect,
  catCount: number,
  drawMarkers: boolean,
  valFmt?: string,
  midCategory = false,
  reversed = false,
): void {
  const segments = computeLineSegments(item, range, plot, catCount, midCategory, reversed);
  if (segments.length === 0) return;
  const color = item.series.noFill
    ? "transparent"
    : resolveSeriesColor(item.series, item.colorIndex);
  const points = segments.flat();
  const visiblePoints = points.filter(({ v }) => v >= range.minVal && v <= range.maxVal);
  const clipLine =
    visiblePoints.length !== points.length &&
    typeof ctx.clip === "function" &&
    typeof ctx.rect === "function";
  if (clipLine) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const seg of segments) {
    for (let i = 0; i < seg.length; i++) {
      const pt = seg[i];
      if (!pt) continue;
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
  }
  ctx.stroke();
  if (clipLine) ctx.restore();
  if (drawMarkers && typeof ctx.arc === "function") drawLineMarkers(ctx, visiblePoints, color);
  if (item.series.showVal) drawLineDataLabels(ctx, visiblePoints, plot, valFmt);
}

/** Renders a pie chart honoring per-slice `c:dPt` colors and optional `showVal` slice labels (#1600). */
export function renderPieSeries(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  const geom = computePieGeometry(chart, plot);
  if (!geom) return;
  const { cx, cy, radius, slices, valueFormatCode } = geom;
  const labelEntries: Array<{ angle: number; label: string; light: boolean }> = [];
  for (const slice of slices) {
    ctx.fillStyle = slice.color;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, slice.startAngle, slice.endAngle);
    ctx.closePath();
    ctx.fill();
    if (slice.showVal && slice.sliceAngle >= 0.18) {
      labelEntries.push({
        angle: slice.startAngle + slice.sliceAngle / 2,
        label: formatChartNumber(slice.rawValue, valueFormatCode),
        light: slice.light,
      });
    }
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
