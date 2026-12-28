import {
  resolveCategoryCrossing,
  resolveValueCrossing,
  valueAxisCoordinate,
} from "./office-chart/axis-crossing.js";
import { drawAxisLines } from "./office-chart/axis-lines.js";
import { drawVerticalAxisTitles } from "./office-chart/axis-titles.js";
import type { DateCategoryScale } from "./office-chart/date-categories.js";
import { resolveLogRange } from "./office-chart/log-axis.js";
import { markChartCategoryTicks, markChartValueTicks } from "./office-chart/major-tick-marks.js";
import {
  drawValueGrid,
  drawVerticalValueTicks,
  fitLinearAxis,
  formatValueAxisTick,
  valueAxisTicks,
} from "./office-chart/value-axis-ticks.js";
import { formatChartNumber } from "./office-chart-format.js";
import {
  AXIS_LABEL_FONT_SIZE,
  type CategoryLabelLayout,
  drawAxisTitleText,
  drawHorizontalCategoryLabels,
  drawVerticalCategoryLabels,
  planCategoryLabelLayout,
} from "./office-chart-labels.js";
import type { OoxmlChart, OoxmlChartAxis, OoxmlChartSeries } from "./office-chart-parser.js";

export { horizontalCategorySlot } from "./office-chart/axis-crossing.js";
export type { CategoryLabelLayout };
export { planCategoryLabelLayout };

export interface ValueRange {
  minVal: number;
  maxVal: number;
  logBase?: number;
  majorStep?: number;
}

export interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
  dateScale?: DateCategoryScale;
  layoutBounds?: { x: number; y: number; width: number; height: number };
}

export interface AxisDrawOptions {
  catFmt?: string;
  textColor?: string | undefined;
  valFmt?: string;
  secValFmt?: string;
  date1904?: boolean;
  catTitle?: string;
  valTitle?: string;
  secValTitle?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  hasLegend?: boolean;
  legendExtraBottom?: number | undefined;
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
  const logRange = stacked ? undefined : resolveLogRange(series, axisMeta);
  if (logRange) return logRange;
  let base: ValueRange;
  const lineOnly = series.every((s) => (s.seriesType ?? chartType) === "line");
  if (!stacked) {
    base = chartValueRange(series, lineOnly);
  } else {
    const bars = series.filter((s) => (s.seriesType ?? chartType) === "bar");
    if (bars.length === 0) {
      base = chartValueRange(series);
    } else {
      const barRange = stackedBarValueRange(bars, percentStacked);
      const lines = series.filter((s) => (s.seriesType ?? chartType) !== "bar");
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
  const bounded = applyAxisBounds(base, axisMeta);
  const automatic = axisMeta?.min === undefined || axisMeta.max === undefined;
  return fitLinearAxis(bounded, axisMeta, automatic, percentStacked);
}

function setAxisLabelStyle(ctx: CanvasRenderingContext2D, color: string | undefined): void {
  ctx.fillStyle = color ?? "#475569";
  ctx.font = `400 ${AXIS_LABEL_FONT_SIZE}px system-ui, sans-serif`;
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
  const outward = rightTicks ? 1 : -1;
  const tickX = valueX + 4 * outward;
  const ticks = valueAxisTicks(primaryRange);
  drawValueGrid(ctx, plot, primaryRange, options?.valueAxis, false, ticks.values);
  if (secondaryRange) {
    drawValueGrid(
      ctx,
      plot,
      secondaryRange,
      options?.secondaryValueAxis,
      false,
      valueAxisTicks(secondaryRange).values,
      false,
    );
  }
  setAxisLabelStyle(ctx, options?.textColor);
  if (!options?.hideValueLabels) {
    ctx.textAlign = rightTicks ? "left" : "right";
    drawVerticalValueTicks(ctx, plot, primaryRange, ticks, tickX, {
      axis: options?.valueAxis,
      percentStacked,
      fmt: options?.valFmt,
      date1904: options?.date1904,
      bounds: options?.bounds,
    });
  }

  drawAxisLines(ctx, plot, {
    vertical: options?.valueAxis?.deleted ? undefined : valueX,
    horizontal: options?.categoryAxis?.deleted ? undefined : categoryY,
    secondary: secondaryRange && !options?.secondaryValueAxis?.deleted ? x + w : undefined,
  });

  markChartCategoryTicks(
    ctx,
    plot,
    cats.length,
    options?.categoryAxis,
    { stationary: categoryY, parallel: true, outward: 1 },
    options?.midCategory,
    options?.categoryOrientation === "maxMin",
  );
  markChartValueTicks(ctx, plot, primaryRange, ticks.values, options?.valueAxis, {
    stationary: valueX,
    parallel: false,
    outward,
  });
  if (secondaryRange && !options?.hideSecondaryValueLabels) {
    ctx.textAlign = "left";
    drawVerticalValueTicks(ctx, plot, secondaryRange, valueAxisTicks(secondaryRange), x + w + 4, {
      axis: options?.secondaryValueAxis,
      percentStacked: false,
      fmt: options?.secValFmt,
      date1904: options?.date1904,
      bounds: options?.bounds,
    });
  }

  if (cats.length > 0 && !options?.hideCategoryLabels) {
    const stride = options?.categoryAxis?.tickLblSkip;
    const layout =
      options?.catLayout ??
      planCategoryLabelLayout(
        cats,
        w,
        options?.catFmt,
        options?.date1904 ?? false,
        ctx,
        stride,
        options?.categoryAxis?.tickLabelRotation,
      );
    drawVerticalCategoryLabels(
      ctx,
      plot,
      layout,
      options?.midCategory,
      stride,
      options?.categoryOrientation === "maxMin",
      options,
    );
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
  const ticks = valueAxisTicks(range);
  drawValueGrid(ctx, plot, range, options?.valueAxis, true, ticks.values);
  drawAxisLines(ctx, plot, {
    vertical: options?.categoryAxis?.deleted ? undefined : categoryX,
    horizontal: options?.valueAxis?.deleted ? undefined : valueY,
  });

  setAxisLabelStyle(ctx, options?.textColor);
  if (!options?.hideValueLabels) {
    ctx.textAlign = "center";
    for (const value of ticks.values) {
      ctx.fillText(
        formatValueAxisTick(
          value,
          ticks.step,
          options?.valueAxis,
          percentStacked,
          options?.valFmt,
          options?.date1904,
        ),
        valueAxisCoordinate(plot, range, value, true),
        valueY + 11,
      );
    }
  }

  markChartCategoryTicks(
    ctx,
    plot,
    cats.length,
    options?.categoryAxis,
    { stationary: categoryX, parallel: false, outward: -1 },
    false,
    options?.categoryOrientation === "maxMin",
  );
  markChartValueTicks(ctx, plot, range, ticks.values, options?.valueAxis, {
    stationary: valueY,
    parallel: true,
    outward: 1,
  });
  drawHorizontalCategoryLabels(ctx, cats, plot, options);
  if (options?.valTitle && options.bounds && !options.valueAxis?.deleted) {
    const titleY =
      options.bounds.y +
      options.bounds.height -
      (options.hasLegend ? 23 : 8) -
      (options.legendExtraBottom ?? 0);
    drawAxisTitleText(ctx, options.valTitle, x + w / 2, titleY, 0);
  }
  ctx.textAlign = "left";
}
