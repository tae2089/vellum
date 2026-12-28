import { drawFancyChartOutline } from "./office-chart/chart-frame.js";
import { drawChartDropLines, drawChartStackedConnectors } from "./office-chart/connector-lines.js";
import {
  type ChartPointLabel,
  type DataLabelPosition,
  resolveChartPointLabel,
} from "./office-chart/data-labels.js";
import { type ChartLineAppearance, traceSmoothChartLine } from "./office-chart/line-appearance.js";
import {
  type ChartStyleEffects,
  paintGlossFill,
  withChartShadow,
} from "./office-chart/style-effects.js";
import type { PlotRect, ValueRange } from "./office-chart-axes.js";
import type { BarGeometryOptions } from "./office-chart-bar-geometry.js";
import { estimateTextWidth } from "./office-chart-format.js";
import {
  type ChartBarRect,
  type ChartLinePoint,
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

function drawInsideBarLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  bar: ChartBarRect,
  horizontal: boolean,
  position: DataLabelPosition,
): void {
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (!bar.noFill && !isLightHex(bar.color)) ctx.fillStyle = "#ffffff";
  const category = bar.primaryCoord + bar.barThickness / 2;
  const middle = (bar.barStart + bar.barEnd) / 2;
  const inset = Math.min(5, (bar.barEnd - bar.barStart) / 2);
  const baseAtStart = bar.isPos === horizontal;
  const before = position === "inBase" ? baseAtStart : !baseAtStart;
  const value = position === "ctr" ? middle : before ? bar.barStart + inset : bar.barEnd - inset;
  if (horizontal) {
    if (position !== "ctr") ctx.textAlign = before ? "left" : "right";
    ctx.fillText(text, value, category);
  } else ctx.fillText(text, category, value);
}

function drawBarDataLabel(
  ctx: CanvasRenderingContext2D,
  label: ChartPointLabel,
  bar: ChartBarRect,
  horizontal: boolean,
): void {
  ctx.save();
  ctx.fillStyle = "#0f172a";
  ctx.font = "500 8px system-ui, sans-serif";
  if (label.position === "ctr" || label.position === "inBase" || label.position === "inEnd") {
    drawInsideBarLabel(ctx, label.text, bar, horizontal, label.position);
  } else if (horizontal) {
    drawHorizontalBarLabel(ctx, label.text, bar);
  } else {
    ctx.textAlign = "center";
    const cx = bar.primaryCoord + bar.barThickness / 2;
    const minY = bar.axisStart + 8;
    const maxY = bar.axisStart + bar.axisLen - 3;
    const rawY = bar.isPos ? bar.barStart - 3 : bar.barEnd + 9;
    if (rawY < minY || rawY > maxY) drawInsideBarLabel(ctx, label.text, bar, false, "inEnd");
    else ctx.fillText(label.text, cx, rawY);
  }
  ctx.restore();
}

function drawBarOutline(ctx: CanvasRenderingContext2D, bar: ChartBarRect): void {
  const { strokeColor, strokePaint, x, y, w, h } = bar;
  if ((!strokeColor && !strokePaint) || w <= 0 || h <= 0) return;
  ctx.save();
  if (strokePaint) {
    drawFancyChartOutline(
      ctx,
      { x, y, width: w, height: h },
      strokePaint,
      bar.strokeWidth ?? 1,
      strokeColor ?? "#64748b",
    );
  } else {
    ctx.strokeStyle = strokeColor ?? "#64748b";
    ctx.lineWidth = bar.strokeWidth ?? 1;
    ctx.strokeRect(x, y, w, h);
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
  options?: BarGeometryOptions & { date1904?: boolean; effects?: ChartStyleEffects },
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
  if (stacked) drawChartStackedConnectors(ctx, bars, items, horizontal);
  for (const bar of bars) {
    const item = items[bar.seriesIndex];
    const barEffects = item?.series.noStyleEffects ? undefined : options?.effects;
    if (!bar.noFill) {
      withChartShadow(ctx, barEffects?.shadow, () => {
        ctx.fillStyle = paintGlossFill(
          ctx,
          { x: bar.x, y: bar.y, width: bar.w, height: bar.h },
          bar.color,
          barEffects?.gloss,
          horizontal,
        );
        ctx.fillRect(bar.x, bar.y, bar.w, bar.h);
      });
    }
    drawBarOutline(ctx, bar);
    if (!item || (!item.series.showVal && !item.series.dataLabels)) continue;
    const label = resolveChartPointLabel(
      item.series,
      bar.categoryIndex,
      percentStacked ? bar.normVal : bar.rawVal,
      {
        fmt: valFmt,
        percentStacked,
        seriesIndex: item.colorIndex,
        date1904: options?.date1904,
      },
    );
    if (label) drawBarDataLabel(ctx, label, bar, horizontal);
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
  points: readonly ChartLinePoint[],
  plot: PlotRect,
  item: IndexedSeries,
  valFmt?: string,
): void {
  ctx.save();
  ctx.fillStyle = "#0f172a";
  ctx.font = "500 8px system-ui, sans-serif";
  ctx.textAlign = "center";
  for (const pt of points) {
    const label = resolveChartPointLabel(item.series, pt.index, pt.rawV, {
      fmt: valFmt,
      seriesIndex: item.colorIndex,
    });
    if (!label) continue;
    const aboveY = pt.y - 8;
    const ly =
      aboveY < plot.y + 4
        ? Math.min(plot.y + plot.h - 2, pt.y + 13)
        : Math.min(plot.y + plot.h - 2, aboveY);
    ctx.fillText(
      label.text,
      pt.x,
      label.position === "b" ? Math.min(plot.y + plot.h, pt.y + 11) : ly,
    );
  }
  ctx.restore();
}

function traceChartLineSegment(
  ctx: CanvasRenderingContext2D,
  points: readonly ChartLinePoint[],
  smooth: boolean,
): void {
  for (const [i, point] of points.entries()) {
    if (i === 0) ctx.moveTo(point.x, point.y);
    else if (smooth) traceSmoothChartLine(ctx, points, i, point);
    else ctx.lineTo(point.x, point.y);
  }
}

function drawSeriesLinePaths(
  ctx: CanvasRenderingContext2D,
  segments: readonly ChartLinePoint[][],
  color: string,
  appearance?: ChartLineAppearance,
): void {
  if (appearance?.width === 0) return;
  const width = appearance?.width ?? 2;
  const dash = appearance?.dash;
  if (dash) ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash.map((length) => length * width));
  ctx.beginPath();
  const smooth = appearance?.smooth && typeof ctx.bezierCurveTo === "function";
  for (const seg of segments) traceChartLineSegment(ctx, seg, smooth === true);
  ctx.stroke();
  if (dash) ctx.restore();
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
  dropTo = plot.y + plot.h,
  effects?: ChartStyleEffects,
): void {
  const segments = computeLineSegments(item, range, plot, catCount, midCategory, reversed);
  if (segments.length === 0) return;
  const color = item.series.noFill
    ? "transparent"
    : resolveSeriesColor(item.series, item.colorIndex);
  const points = segments.flat();
  const visiblePoints = points.filter(({ v }) => v >= range.minVal && v <= range.maxVal);
  if (item.series.connector)
    drawChartDropLines(ctx, visiblePoints, dropTo, plot, item.series.connector);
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
  const appearance = item.series.lineAppearance;
  const lineEffects = item.series.noStyleEffects ? undefined : effects;
  withChartShadow(ctx, lineEffects?.shadow, () =>
    drawSeriesLinePaths(ctx, segments, color, appearance),
  );
  if (clipLine) ctx.restore();
  if (drawMarkers && !appearance?.hideMarkers && typeof ctx.arc === "function")
    drawLineMarkers(ctx, visiblePoints, color);
  if (item.series.showVal || item.series.dataLabels)
    drawLineDataLabels(ctx, visiblePoints, plot, item, valFmt);
}

/** Renders a pie chart honoring per-slice `c:dPt` colors and optional `showVal` slice labels (#1600). */
export function renderPieSeries(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  const geom = computePieGeometry(chart, plot);
  const series = chart.series[0];
  if (!geom || !series) return;
  const { cx, cy, radius, slices, valueFormatCode } = geom;
  const labelEntries: Array<{
    angle: number;
    label: string;
    light: boolean;
    x: number;
    y: number;
  }> = [];
  const pieEffects = series.noStyleEffects ? undefined : chart.styleSurface?.effects;
  for (const slice of slices) {
    const x = cx + slice.offsetX;
    const y = cy + slice.offsetY;
    withChartShadow(ctx, pieEffects?.shadow, () => {
      ctx.fillStyle = paintGlossFill(
        ctx,
        { x: x - radius, y: y - radius, width: radius * 2, height: radius * 2 },
        slice.color,
        pieEffects?.gloss,
        false,
      );
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, radius, slice.startAngle, slice.endAngle);
      ctx.closePath();
      ctx.fill();
    });
    if (slice.sliceAngle >= 0.18 && (series.showVal || series.dataLabels)) {
      const label = resolveChartPointLabel(series, slice.index, slice.rawValue, {
        fmt: valueFormatCode,
        seriesIndex: 0,
        date1904: chart.date1904,
        percentage: slice.sliceAngle / (Math.PI * 2),
      });
      if (label)
        labelEntries.push({
          angle: slice.startAngle + slice.sliceAngle / 2,
          label: label.text,
          light: slice.light,
          x,
          y,
        });
    }
  }
  if (labelEntries.length > 0) {
    ctx.save();
    ctx.font = "600 9px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const entry of labelEntries) {
      const lx = entry.x + Math.cos(entry.angle) * radius * 0.62;
      const ly = entry.y + Math.sin(entry.angle) * radius * 0.62;
      ctx.fillStyle = entry.light ? "#0f172a" : "#ffffff";
      ctx.fillText(entry.label, lx, ly);
    }
    ctx.restore();
  }
}
