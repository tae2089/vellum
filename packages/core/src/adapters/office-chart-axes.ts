import {
  resolveCategoryCrossing,
  resolveValueCrossing,
  valueAxisCoordinate,
} from "./office-chart/axis-crossing.js";
import { drawAxisLines } from "./office-chart/axis-lines.js";
import {
  formatChartCategory,
  formatChartNumber,
  truncateWithEllipsis,
} from "./office-chart-format.js";
import {
  AXIS_LABEL_FONT_SIZE,
  type CategoryLabelLayout,
  drawAxisTitleText,
  drawVerticalCategoryLabels,
  planCategoryLabelLayout,
} from "./office-chart-labels.js";
import type { OoxmlChart, OoxmlChartAxis, OoxmlChartSeries } from "./office-chart-parser.js";

export type { CategoryLabelLayout };
export { planCategoryLabelLayout };

export interface ValueRange {
  minVal: number;
  maxVal: number;
}

export interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AxisDrawOptions {
  catFmt?: string;
  valFmt?: string;
  secValFmt?: string;
  date1904?: boolean;
  catTitle?: string;
  valTitle?: string;
  secValTitle?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  hasLegend?: boolean;
  catLayout?: CategoryLabelLayout;
  hideCategoryLabels?: boolean;
  categoryOrientation?: OoxmlChartAxis["orientation"];
  categoryAxis?: OoxmlChartAxis | undefined;
  midCategory?: boolean;
  valueAxis?: OoxmlChartAxis | undefined;
  secondaryValueAxis?: OoxmlChartAxis | undefined;
  hideValueLabels?: boolean;
  hideSecondaryValueLabels?: boolean;
}

export function isStackedGrouping(grouping: string | undefined): boolean {
  return grouping === "stacked" || grouping === "percentStacked";
}

export function isHorizontalBar(chart: OoxmlChart): boolean {
  return chart.type === "bar" && chart.barDir === "bar";
}

/** Returns the horizontal center coordinate for category slot `idx`. */
export function categoryCenterX(plot: PlotRect, idx: number, count: number): number {
  const safeCount = Math.max(1, count);
  return plot.x + (idx + 0.5) * (plot.w / safeCount);
}

/** Maps a category index onto the top-down slot order for a horizontal bar chart. */
export function horizontalCategorySlot(
  index: number,
  count: number,
  orientation?: OoxmlChartAxis["orientation"],
): number {
  return orientation === "maxMin" ? index : count - index - 1;
}

export function formatAxisTick(
  val: number,
  percentStacked = false,
  numFmt?: string,
  step?: number,
): string {
  return formatChartNumber(val, numFmt, { step, percentStacked });
}

export function chartValueRange(
  series: readonly OoxmlChartSeries[],
  tightenPositiveRange = false,
): ValueRange {
  const nums = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const dataMin = Math.min(...nums);
  const maxVal = Math.max(0, ...nums);
  const span = maxVal - dataMin;
  // A narrow, positive line range can omit zero; columns still need a zero baseline.
  const minVal =
    tightenPositiveRange && span > 0 && span < maxVal / 6
      ? dataMin - span / 2
      : Math.min(0, dataMin);
  if (maxVal === minVal) return { minVal: 0, maxVal: 1 };
  return { minVal, maxVal };
}

export function categoryAbsSum(series: readonly OoxmlChartSeries[], idx: number): number {
  let sum = 0;
  for (const s of series) {
    const v = s.values[idx];
    if (v !== undefined && Number.isFinite(v)) sum += Math.abs(v);
  }
  return sum;
}

function categorySignedTotals(
  series: readonly OoxmlChartSeries[],
  idx: number,
  percentStacked: boolean,
): { pos: number; neg: number; hasNegative: boolean } {
  let pos = 0;
  let neg = 0;
  let absSum = 0;
  let hasNegative = false;
  for (const s of series) {
    const v = s.values[idx];
    if (v === undefined || !Number.isFinite(v)) continue;
    absSum += Math.abs(v);
    if (v >= 0) pos += v;
    else {
      neg += v;
      hasNegative = true;
    }
  }
  if (percentStacked) {
    pos = absSum > 0 ? (pos / absSum) * 100 : 0;
    neg = absSum > 0 ? (neg / absSum) * 100 : 0;
  }
  return { pos, neg, hasNegative };
}

export function stackedBarValueRange(
  series: readonly OoxmlChartSeries[],
  percentStacked: boolean,
): ValueRange {
  const count = Math.max(0, ...series.map((s) => s.values.length));
  if (count === 0) return { minVal: 0, maxVal: percentStacked ? 100 : 1 };
  let minTotal = 0;
  let maxTotal = 0;
  let hasNegative = false;
  for (let i = 0; i < count; i++) {
    const t = categorySignedTotals(series, i, percentStacked);
    if (t.hasNegative) hasNegative = true;
    maxTotal = Math.max(maxTotal, t.pos);
    minTotal = Math.min(minTotal, t.neg);
  }
  if (percentStacked) {
    return { minVal: hasNegative ? minTotal : 0, maxVal: maxTotal > 0 ? maxTotal : 100 };
  }
  return maxTotal === minTotal ? { minVal: 0, maxVal: 1 } : { minVal: minTotal, maxVal: maxTotal };
}

function applyAxisBounds(range: ValueRange, axisMeta: OoxmlChartAxis | undefined): ValueRange {
  if (!axisMeta) return range;
  let minVal =
    axisMeta.min !== undefined && Number.isFinite(axisMeta.min) ? axisMeta.min : range.minVal;
  let maxVal =
    axisMeta.max !== undefined && Number.isFinite(axisMeta.max) ? axisMeta.max : range.maxVal;
  if (maxVal <= minVal) {
    if (axisMeta.min !== undefined && axisMeta.max === undefined) maxVal = minVal + 1;
    else if (axisMeta.max !== undefined && axisMeta.min === undefined) minVal = maxVal - 1;
    else return { minVal: 0, maxVal: 1 };
  }
  return { minVal, maxVal };
}

export function computeAxisRange(
  series: readonly OoxmlChartSeries[],
  stacked: boolean,
  percentStacked: boolean,
  chartType: OoxmlChart["type"],
  axisMeta?: OoxmlChartAxis,
): ValueRange {
  let base: ValueRange;
  const lineOnly = series.every((s) => (s.seriesType ?? chartType) === "line");
  if (!stacked) {
    base = chartValueRange(series, lineOnly);
  } else {
    const bars = series.filter((s) => (s.seriesType ?? chartType) === "bar");
    if (bars.length === 0) {
      base = chartValueRange(series, lineOnly);
    } else {
      const barRange = stackedBarValueRange(bars, percentStacked);
      const lines = series.filter((s) => (s.seriesType ?? chartType) === "line");
      if (lines.length === 0) {
        base = barRange;
      } else {
        const lineRange = chartValueRange(lines);
        base = {
          minVal: Math.min(barRange.minVal, lineRange.minVal),
          maxVal: Math.max(barRange.maxVal, lineRange.maxVal),
        };
      }
    }
  }
  return applyAxisBounds(base, axisMeta);
}

function drawVerticalAxisTitles(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  options: AxisDrawOptions | undefined,
): void {
  const b = options?.bounds;
  if (!options || !b) return;
  if (options.valTitle && !options.valueAxis?.deleted) {
    const atRight = options.valueAxis?.crosses === "max" && !options.secValTitle;
    drawAxisTitleText(
      ctx,
      options.valTitle,
      atRight ? b.x + b.width - 10 : b.x + 10,
      plot.y + plot.h / 2,
      atRight ? Math.PI / 2 : -Math.PI / 2,
    );
  }
  if (options.secValTitle && !options.secondaryValueAxis?.deleted) {
    drawAxisTitleText(
      ctx,
      options.secValTitle,
      b.x + b.width - 10,
      plot.y + plot.h / 2,
      Math.PI / 2,
    );
  }
  if (options.catTitle && !options.categoryAxis?.deleted) {
    const titleY = options.hasLegend ? b.y + b.height - 23 : b.y + b.height - 8;
    drawAxisTitleText(ctx, options.catTitle, plot.x + plot.w / 2, titleY, 0);
  }
}

export function drawVerticalAxes(
  ctx: CanvasRenderingContext2D,
  cats: readonly string[],
  primaryRange: ValueRange,
  secondaryRange: ValueRange | null,
  percentStacked: boolean,
  plot: PlotRect,
  options?: AxisDrawOptions,
): void {
  const { x, y, w, h } = plot;
  const crossing = resolveValueCrossing(primaryRange, options?.categoryAxis);
  const categoryY =
    crossing === undefined ? y + h : valueAxisCoordinate(plot, primaryRange, crossing, false);
  const valueCrossing = resolveCategoryCrossing(cats.length, options?.valueAxis) ?? 0;
  const valueX = x + valueCrossing * w;
  const rightTicks = valueCrossing === 1 && !secondaryRange;
  const tickX = valueX + (rightTicks ? 4 : -4);
  const pStep = (primaryRange.maxVal - primaryRange.minVal) / 2;
  const pMid = (primaryRange.maxVal + primaryRange.minVal) / 2;
  ctx.fillStyle = "#475569";
  ctx.font = `400 ${AXIS_LABEL_FONT_SIZE}px system-ui, sans-serif`;
  if (!options?.hideValueLabels) {
    ctx.textAlign = rightTicks ? "left" : "right";
    ctx.fillText(
      formatAxisTick(primaryRange.maxVal, percentStacked, options?.valFmt, pStep),
      tickX,
      y + 6,
    );
    ctx.fillText(
      formatAxisTick(pMid, percentStacked, options?.valFmt, pStep),
      tickX,
      y + h / 2 + 3,
    );
    ctx.fillText(
      formatAxisTick(primaryRange.minVal, percentStacked, options?.valFmt, pStep),
      tickX,
      y + h,
    );
  }

  drawAxisLines(ctx, plot, {
    vertical: options?.valueAxis?.deleted ? undefined : valueX,
    horizontal: options?.categoryAxis?.deleted ? undefined : categoryY,
    secondary: secondaryRange && !options?.secondaryValueAxis?.deleted ? x + w : undefined,
  });

  if (secondaryRange && !options?.hideSecondaryValueLabels) {
    const sStep = (secondaryRange.maxVal - secondaryRange.minVal) / 2;
    const sMid = (secondaryRange.maxVal + secondaryRange.minVal) / 2;
    ctx.textAlign = "left";
    ctx.fillText(
      formatAxisTick(secondaryRange.maxVal, false, options?.secValFmt, sStep),
      x + w + 4,
      y + 6,
    );
    ctx.fillText(formatAxisTick(sMid, false, options?.secValFmt, sStep), x + w + 4, y + h / 2 + 3);
    ctx.fillText(
      formatAxisTick(secondaryRange.minVal, false, options?.secValFmt, sStep),
      x + w + 4,
      y + h,
    );
  }

  if (cats.length > 0 && !options?.hideCategoryLabels) {
    const layout =
      options?.catLayout ??
      planCategoryLabelLayout(cats, w, options?.catFmt, options?.date1904 ?? false, ctx);
    drawVerticalCategoryLabels(ctx, plot, layout, options?.midCategory);
  }
  drawVerticalAxisTitles(ctx, plot, options);
  ctx.textAlign = "left";
}

export function drawHorizontalAxes(
  ctx: CanvasRenderingContext2D,
  cats: readonly string[],
  range: ValueRange,
  percentStacked: boolean,
  plot: PlotRect,
  options?: AxisDrawOptions,
): void {
  const { x, y, w, h } = plot;
  const crossing = resolveValueCrossing(range, options?.categoryAxis);
  const categoryX = crossing === undefined ? x : valueAxisCoordinate(plot, range, crossing, true);
  const valueCrossing = resolveCategoryCrossing(cats.length, options?.valueAxis);
  const valueY =
    valueCrossing === undefined
      ? y + h
      : y + h * (options?.categoryOrientation === "maxMin" ? valueCrossing : 1 - valueCrossing);
  drawAxisLines(ctx, plot, {
    vertical: options?.categoryAxis?.deleted ? undefined : categoryX,
    horizontal: options?.valueAxis?.deleted ? undefined : valueY,
  });

  const step = (range.maxVal - range.minVal) / 2;
  const mid = (range.maxVal + range.minVal) / 2;
  ctx.fillStyle = "#475569";
  ctx.font = `400 ${AXIS_LABEL_FONT_SIZE}px system-ui, sans-serif`;
  if (!options?.hideValueLabels) {
    ctx.textAlign = "center";
    ctx.fillText(
      formatAxisTick(range.minVal, percentStacked, options?.valFmt, step),
      x,
      valueY + 11,
    );
    ctx.fillText(
      formatAxisTick(mid, percentStacked, options?.valFmt, step),
      x + w / 2,
      valueY + 11,
    );
    ctx.fillText(
      formatAxisTick(range.maxVal, percentStacked, options?.valFmt, step),
      x + w,
      valueY + 11,
    );
  }

  if (cats.length > 0 && !options?.hideCategoryLabels) {
    ctx.textAlign = "right";
    const catStep = h / cats.length;
    const maxW = Math.max(18, x - (options?.bounds?.x ?? 0) - 8);
    for (let i = 0; i < cats.length; i++) {
      const formatted = formatChartCategory(
        cats[i] ?? "",
        options?.catFmt,
        options?.date1904 ?? false,
      );
      ctx.fillText(
        truncateWithEllipsis(formatted, maxW, AXIS_LABEL_FONT_SIZE, ctx),
        x - 4,
        y +
          (horizontalCategorySlot(i, cats.length, options?.categoryOrientation) + 0.5) * catStep +
          3,
      );
    }
  }
  if (options?.valTitle && options.bounds && !options.valueAxis?.deleted) {
    const titleY = options.hasLegend
      ? options.bounds.y + options.bounds.height - 23
      : options.bounds.y + options.bounds.height - 8;
    drawAxisTitleText(ctx, options.valTitle, x + w / 2, titleY, 0);
  }
  ctx.textAlign = "left";
}
