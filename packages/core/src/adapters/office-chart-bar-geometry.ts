import {
  axisValueFraction,
  resolveValueCrossing,
  valueAxisCoordinate,
} from "./office-chart/axis-crossing.js";
import { dateCategoryFraction } from "./office-chart/date-categories.js";
import { categoryAbsSum, type PlotRect, type ValueRange } from "./office-chart-axes.js";
import type { ChartBarRect, IndexedChartSeries } from "./office-chart-geometry.js";
import { resolvePointColor, resolveSeriesColor } from "./office-chart-legend.js";
import type { OoxmlChartAxis } from "./office-chart-parser.js";

export interface BarGeometryOptions {
  categoryOrientation?: OoxmlChartAxis["orientation"];
  categoryAxis?: OoxmlChartAxis;
}

interface BarGeometryParams {
  horizontal: boolean;
  stacked: boolean;
  percentStacked: boolean;
  baseVal: number;
  span: number;
  range: ValueRange;
  axisPlot: PlotRect;
  axisStart: number;
  axisLen: number;
  catStart: number;
  groupSize: number;
  basePos: number;
  barThickness: number;
  seriesStep: number;
  clusterInset: number;
}

function normalizeBarVal(raw: number, percentStacked: boolean, absSum: number): number | null {
  if (!Number.isFinite(raw)) return null;
  if (!percentStacked) return raw;
  return absSum > 0 ? (raw / absSum) * 100 : null;
}

function resolveBarPaint(
  item: IndexedChartSeries,
  catIdx: number,
  rawValue: number,
): Pick<ChartBarRect, "color" | "strokeColor" | "strokeWidth" | "strokePaint" | "noFill"> {
  const pointColor = item.series.pointColors?.[catIdx];
  const paletteColor = item.series.varyColors
    ? resolvePointColor(item.series, catIdx)
    : resolveSeriesColor(item.series, item.colorIndex);
  const color = pointColor ?? paletteColor;
  const negative =
    !pointColor && !item.series.noFill && rawValue < 0 ? item.series.negativeFillColor : undefined;
  const outline = item.series.pointOutlines?.[catIdx] ?? item.series.barOutline;
  const drawsStroke = !outline?.noStroke && outline?.strokeWidth !== 0;
  const strokeColor = drawsStroke
    ? (outline?.strokeColor ?? (negative ? color : undefined))
    : undefined;
  const strokePaint = drawsStroke ? outline?.strokePaint : undefined;
  return {
    color: negative ?? color,
    ...(!pointColor && item.series.noFill ? { noFill: true } : {}),
    ...(strokeColor || strokePaint
      ? { strokeColor, strokePaint, strokeWidth: outline?.strokeWidth ?? 1 }
      : {}),
  };
}

function barAxisInterval(
  p: BarGeometryParams,
  normVal: number,
  acc: number,
  isPos: boolean,
): [number, number] {
  if (p.stacked && p.range.logBase) {
    const a = valueAxisCoordinate(p.axisPlot, p.range, Math.max(p.range.minVal, acc), p.horizontal);
    const b = valueAxisCoordinate(
      p.axisPlot,
      p.range,
      Math.max(p.range.minVal, acc + normVal),
      p.horizontal,
    );
    return [Math.min(a, b), Math.max(a, b)];
  }
  const fraction = p.range.logBase
    ? axisValueFraction(p.range, normVal) - axisValueFraction(p.range, p.baseVal)
    : (p.stacked ? normVal : normVal - p.baseVal) / p.span;
  const length = Math.abs(fraction) * p.axisLen;
  const offset = (acc / p.span) * p.axisLen;
  const positiveDirection = p.horizontal === isPos;
  const start = positiveDirection ? p.basePos + offset : p.basePos - offset - length;
  return [start, start + length];
}

function makeSingleBarRect(
  p: BarGeometryParams,
  item: IndexedChartSeries,
  catIdx: number,
  slotIdx: number,
  seriesIdx: number,
  rawVal: number,
  normVal: number,
  acc: number,
): ChartBarRect {
  const isPos = p.stacked ? normVal >= 0 : normVal - p.baseVal >= 0;
  const [rawStart, rawEnd] = barAxisInterval(p, normVal, acc, isPos);
  const barStart = Math.max(p.axisStart, Math.min(p.axisStart + p.axisLen, rawStart));
  const barEnd = Math.max(p.axisStart, Math.min(p.axisStart + p.axisLen, rawEnd));
  const size = Math.max(0, barEnd - barStart);
  const baseCoord = p.catStart + slotIdx * p.groupSize;
  const primaryCoord = baseCoord + p.clusterInset + (p.stacked ? 0 : seriesIdx * p.seriesStep);
  return {
    categoryIndex: catIdx,
    seriesIndex: seriesIdx,
    x: p.horizontal ? barStart : primaryCoord,
    y: p.horizontal ? primaryCoord : barStart,
    w: p.horizontal ? size : p.barThickness,
    h: p.horizontal ? p.barThickness : size,
    ...resolveBarPaint(item, catIdx, rawVal),
    isPos,
    rawVal,
    normVal,
    showVal: Boolean(item.series.showVal),
    primaryCoord,
    barStart,
    barEnd,
    barThickness: p.barThickness,
    axisStart: p.axisStart,
    axisLen: p.axisLen,
  };
}

function buildBarCategoryRects(
  p: BarGeometryParams,
  items: readonly IndexedChartSeries[],
  catIdx: number,
  slotIdx: number,
  absSum: number,
  out: ChartBarRect[],
): void {
  let posAcc = 0;
  let negAcc = 0;
  for (let s = 0; s < items.length; s++) {
    const item = items[s];
    const rawVal = item?.series.values[catIdx];
    if (!item || rawVal === undefined) continue;
    const normVal = normalizeBarVal(rawVal, p.percentStacked, absSum);
    if (normVal === null || (p.range.logBase && normVal <= 0)) continue;
    const acc = p.stacked ? (normVal >= 0 ? posAcc : Math.abs(negAcc)) : 0;
    out.push(makeSingleBarRect(p, item, catIdx, slotIdx, s, rawVal, normVal, acc));
    if (!p.stacked) continue;
    if (normVal >= 0) posAcc += normVal;
    else negAcc += normVal;
  }
}

function clusterMetrics(
  groupSize: number,
  itemCount: number,
  overlap: number,
  stacked: boolean,
  reverse: boolean,
  gapWidth?: number,
): Pick<BarGeometryParams, "barThickness" | "seriesStep" | "clusterInset"> {
  const fill = gapWidth === undefined ? (stacked ? 0.64 : 0.72) : 100 / (100 + gapWidth);
  if (stacked) {
    return {
      barThickness: Math.max(gapWidth === undefined ? 2 : 1, groupSize * fill),
      seriesStep: 0,
      clusterInset: (groupSize * (1 - fill)) / 2,
    };
  }
  const seriesGaps = itemCount - 1;
  const stepRatio = 1 - overlap / 100;
  const barThickness = (groupSize * fill) / (1 + seriesGaps * stepRatio);
  const seriesStep = barThickness * stepRatio;
  return {
    barThickness,
    seriesStep: reverse ? -seriesStep : seriesStep,
    clusterInset: (groupSize * (1 - fill)) / 2 + (reverse ? seriesGaps * seriesStep : 0),
  };
}

function dateSlotParams(
  params: BarGeometryParams,
  fraction: number | undefined,
  length: number,
  slot: number,
): BarGeometryParams {
  if (fraction === undefined) return params;
  return {
    ...params,
    catStart: params.catStart + fraction * length - params.groupSize * (slot + 0.5),
  };
}

function resolveBarBaseline(range: ValueRange, stacked: boolean, axis?: OoxmlChartAxis): number {
  if (stacked) return range.logBase ? range.minVal : 0;
  return resolveValueCrossing(range, axis) ?? Math.max(range.minVal, Math.min(range.maxVal, 0));
}

/** Computes exact bar rectangles (including negative bars below the baseline) in top-down coords. */
export function computeBarGroupGeometry(
  items: readonly IndexedChartSeries[],
  range: ValueRange,
  plot: PlotRect,
  horizontal: boolean,
  stacked: boolean,
  percentStacked: boolean,
  options?: BarGeometryOptions,
): { bars: ChartBarRect[]; basePos: number } {
  if (items.length === 0) return { bars: [], basePos: horizontal ? plot.x : plot.y + plot.h };
  const rawSeries = items.map((it) => it.series);
  const span = range.maxVal - range.minVal;
  const catLen = horizontal ? plot.h : plot.w;
  const count = Math.max(1, ...rawSeries.map((s) => s.values.length));
  const groupSize = plot.dateScale
    ? Math.max(1, catLen * plot.dateScale.halfDay * 2)
    : catLen / count;
  const baseVal = resolveBarBaseline(range, stacked, options?.categoryAxis);
  const basePos = valueAxisCoordinate(plot, range, baseVal, horizontal);
  const orientation = options?.categoryOrientation;
  // On a bottom-up category axis, the series offsets must increase upwards too.
  const reverseSeriesSlots = orientation === (horizontal ? "minMax" : "maxMin");
  const params: BarGeometryParams = {
    horizontal,
    stacked,
    percentStacked,
    baseVal,
    span,
    range,
    axisPlot: plot,
    axisStart: horizontal ? plot.x : plot.y,
    axisLen: horizontal ? plot.w : plot.h,
    catStart: horizontal ? plot.y : plot.x,
    groupSize,
    basePos,
    ...clusterMetrics(
      groupSize,
      items.length,
      items[0]?.series.barOverlap ?? 0,
      stacked,
      reverseSeriesSlots,
      items[0]?.series.gapWidth,
    ),
  };
  const bars: ChartBarRect[] = [];
  for (let i = 0; i < count; i++) {
    const absSum = percentStacked ? categoryAbsSum(rawSeries, i) : 1;
    const slot = reverseSeriesSlots ? count - 1 - i : i;
    const fraction = dateCategoryFraction(plot.dateScale, i, reverseSeriesSlots);
    buildBarCategoryRects(
      dateSlotParams(params, fraction, catLen, slot),
      items,
      i,
      slot,
      absSum,
      bars,
    );
  }
  return { bars, basePos };
}
