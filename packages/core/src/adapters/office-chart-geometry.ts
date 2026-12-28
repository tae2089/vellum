import type { VellumLocale } from "../i18n.js";
import { categoryPointX, valueAxisCoordinate } from "./office-chart/axis-crossing.js";
import { categoryGroupPadding } from "./office-chart/category-levels.js";
import { resolveDateCategoryScale } from "./office-chart/date-categories.js";
import type { ChartLineOverlay } from "./office-chart/horizontal-line-overlay.js";
import { lineSeriesForAxis, stackChartLines } from "./office-chart/line-stack.js";
import { applyManualChartRect, insetOuterChartPlot } from "./office-chart/manual-layout.js";
import { chartNoticeName, isHorizontalLineCombo } from "./office-chart/plot-support.js";
import { prepareAreaSeries } from "./office-chart/plots/area.js";
import { resolveScatterXRange } from "./office-chart/plots/scatter.js";
import {
  type CategoryLabelLayout,
  computeAxisRange,
  isHorizontalBar,
  isStackedGrouping,
  type PlotRect,
  type ValueRange,
} from "./office-chart-axes.js";
import { resolvePointColor } from "./office-chart-legend.js";
import type { OoxmlChart, OoxmlChartSeries } from "./office-chart-parser.js";

export { computeBarGroupGeometry } from "./office-chart-bar-geometry.js";

export interface ChartBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IndexedChartSeries {
  series: OoxmlChartSeries;
  colorIndex: number;
  spanBlanks?: true;
  plotValues?: number[];
  areaBaseValues?: number[];
}

export interface ChartBarRect {
  noFill?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  categoryIndex: number;
  seriesIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  isPos: boolean;
  rawVal: number;
  normVal: number;
  showVal: boolean;
  primaryCoord: number;
  barStart: number;
  barEnd: number;
  barThickness: number;
  axisStart: number;
  axisLen: number;
}

export interface ChartLinePoint {
  index: number;
  x: number;
  y: number;
  v: number;
  rawV: number;
}

export interface ChartPieSlice {
  index: number;
  startAngle: number;
  endAngle: number;
  sliceAngle: number;
  offsetX: number;
  offsetY: number;
  color: string;
  rawValue: number;
  value: number;
  showVal: boolean;
  light: boolean;
}

export interface ChartPieGeometry {
  cx: number;
  cy: number;
  radius: number;
  slices: ChartPieSlice[];
  valueFormatCode?: string;
}

export interface ChartCartesianPlan {
  verticalOverlay?: ChartLineOverlay;
  horizontal: boolean;
  stacked: boolean;
  percentStacked: boolean;
  primaryRange: ValueRange;
  secondaryRange: ValueRange | null;
  primaryBars: IndexedChartSeries[];
  secondaryBars: IndexedChartSeries[];
  scatterXRange?: ValueRange;
  primaryScatters?: IndexedChartSeries[];
  secondaryScatters?: IndexedChartSeries[];
  primaryAreas?: IndexedChartSeries[];
  secondaryAreas?: IndexedChartSeries[];
  primaryLines: IndexedChartSeries[];
  secondaryLines: IndexedChartSeries[];
  valFmt?: string;
  secValFmt?: string;
  hasSecondary: boolean;
}

/** Returns true when a `#rrggbb` color has high perceived luminance (dark text recommended). */
export function isLightHex(hex: string): boolean {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return false;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b >= 155;
}

/** Shared notice label rendered inside both the viewer canvas and exported PDF (#1214). */
export function resolveUnsupportedChartLabel(
  chart: OoxmlChart,
  locale: VellumLocale = "en",
): string {
  const ko = locale === "ko";
  if (chart.unsupportedType === "limitExceeded") {
    return ko ? "차트를 건너뛰었습니다(데이터 한도 초과)" : "Chart skipped (data limit exceeded)";
  }
  const label = ko ? "지원하지 않는 차트" : "Unsupported chart";
  return chart.unsupportedType
    ? `${label} (${chartNoticeName(chart.unsupportedType, locale)})`
    : label;
}

export function computeChartSidePadding(
  chart: OoxmlChart,
  isBoxedPlot: boolean,
  horizontal: boolean,
  hasSecondary: boolean,
): { padLeft: number; padRight: number } {
  if (!isBoxedPlot) return { padLeft: 16, padRight: 14 };
  const valTitlePad = chart.valAxis?.title && !horizontal ? 14 : 0;
  const secTitlePad = chart.secondaryValAxis?.title ? 14 : 0;
  if (!horizontal && !hasSecondary && chart.valAxis?.crosses === "max") {
    return { padLeft: 14, padRight: 38 + valTitlePad };
  }
  return {
    padLeft: (horizontal ? 52 : 36) + valTitlePad,
    padRight: hasSecondary ? 38 + secTitlePad : 14,
  };
}

export function computeChartBottomPadding(
  chart: OoxmlChart,
  isBoxedPlot: boolean,
  horizontal: boolean,
  hasLegend: boolean,
  boundsHeight: number,
  catLayout: CategoryLabelLayout | undefined,
): number {
  const baseBot = isBoxedPlot ? (hasLegend ? 38 : 24) : hasLegend ? 28 : 16;
  const extraLabelBot =
    catLayout && catLayout.mode !== "horizontal" ? Math.max(0, catLayout.maxRotatedHeight - 14) : 0;
  const bottomTitle = horizontal ? chart.valAxis?.title : chart.catAxis?.title;
  const extraTitleBot = isBoxedPlot && bottomTitle ? 14 : 0;
  return Math.min(
    Math.max(baseBot, Math.floor(boundsHeight * 0.42)),
    baseBot + extraLabelBot + extraTitleBot + categoryGroupPadding(catLayout),
  );
}

function compactPlotInsets(
  height: number,
  top: number,
  bottom: number,
): { top: number; bottom: number } {
  if (height - top - bottom >= 20) return { top, bottom };
  const fittedTop = Math.min(top, Math.floor(height / 3));
  const minPlot = Math.min(8, height);
  return { top: fittedTop, bottom: Math.min(bottom, Math.max(0, height - fittedTop - minPlot)) };
}

/** Computes plot rectangle in top-down chart coordinates shared by viewer and PDF export (#1214). */
export function computeChartPlotRect(
  chart: OoxmlChart,
  bounds: ChartBounds,
  hasLegend: boolean,
  hasSecondary: boolean,
  catLayout?: CategoryLabelLayout,
  side?: { padLeft: number; padRight: number; legendExtraBottom?: number; legendExtraTop?: number },
): PlotRect {
  const isBoxedPlot = chart.type !== "pie" && chart.type !== "unsupported";
  const horizontal = isHorizontalBar(chart);
  const padTop = (chart.title ? 24 : 12) + (side?.legendExtraTop ?? 0);
  const { padLeft, padRight } =
    side ?? computeChartSidePadding(chart, isBoxedPlot, horizontal, hasSecondary);
  const plotW = Math.max(20, bounds.width - padLeft - padRight);
  const padBot =
    computeChartBottomPadding(chart, isBoxedPlot, horizontal, hasLegend, bounds.height, catLayout) +
    (side?.legendExtraBottom ?? 0);
  const fitted = compactPlotInsets(bounds.height, padTop, padBot);
  const manual = applyManualChartRect(chart.plotLayout, bounds, {
    x: bounds.x + padLeft,
    y: bounds.y + fitted.top,
    w: plotW,
    h: Math.max(1, bounds.height - fitted.top - fitted.bottom),
  });
  const rect =
    isBoxedPlot && chart.plotLayout?.target === "outer"
      ? insetOuterChartPlot(manual, {
          left: padLeft,
          right: padRight,
          top: 12,
          bottom: computeChartBottomPadding(chart, true, horizontal, false, manual.h, catLayout),
        })
      : manual;
  const dateScale = resolveDateCategoryScale(chart);
  return dateScale ? { ...rect, dateScale } : rect;
}

function resolveSeriesFmt(
  axisFmt: string | undefined,
  items: readonly IndexedChartSeries[],
): string | undefined {
  return axisFmt ?? items.find((it) => it.series.valueFormatCode)?.series.valueFormatCode;
}

/** Resolves ranges, grouping, and series splits for cartesian charts (shared by viewer and PDF). */
function withDisplayedBlanks(
  chart: OoxmlChart,
  series: OoxmlChartSeries,
  colorIndex: number,
): IndexedChartSeries {
  if ((series.seriesType ?? chart.type) !== "line") return { series, colorIndex };
  if (chart.displayBlanksAs === "span") return { series, colorIndex, spanBlanks: true };
  if (chart.displayBlanksAs !== "zero") return { series, colorIndex };
  const count = Math.max(series.categories.length, series.values.length);
  const values = Array.from({ length: count }, (_, i) => {
    const value = series.values[i];
    return value !== undefined && Number.isFinite(value) ? value : 0;
  });
  return { series: { ...series, values }, colorIndex };
}

export function resolveChartCartesianPlan(chart: OoxmlChart): ChartCartesianPlan {
  // The common fallback used by PDF renders both series on vertical plot coordinates.
  const horizontal = isHorizontalBar(chart) && !isHorizontalLineCombo(chart);
  const percentStacked = chart.grouping === "percentStacked";
  const stacked = isStackedGrouping(chart.grouping);
  const indexed = chart.series.map((series, colorIndex) =>
    withDisplayedBlanks(chart, series, colorIndex),
  );
  const stackLines =
    stacked &&
    chart.type === "line" &&
    indexed.every(({ series }) => (series.seriesType ?? chart.type) === "line");
  const prepare = (items: IndexedChartSeries[]) =>
    stackLines ? stackChartLines(items, percentStacked) : prepareAreaSeries(items);
  const primary = prepare(indexed.filter((it) => it.series.axis !== "secondary"));
  const secondary = prepare(indexed.filter((it) => it.series.axis === "secondary"));
  const pSeries = primary.length > 0 ? primary.map(lineSeriesForAxis) : chart.series;
  const sSeries = secondary.map(lineSeriesForAxis);
  const primaryRange = computeAxisRange(
    pSeries,
    stacked,
    percentStacked,
    chart.type,
    chart.valAxis,
  );
  const secondaryRange =
    sSeries.length > 0
      ? computeAxisRange(sSeries, stacked, percentStacked, chart.type, chart.secondaryValAxis)
      : null;
  const pBars = primary.filter((it) => (it.series.seriesType ?? chart.type) === "bar");
  const sBars = secondary.filter((it) => (it.series.seriesType ?? chart.type) === "bar");
  const pLines = primary.filter((it) => (it.series.seriesType ?? chart.type) === "line");
  const sLines = secondary.filter((it) => (it.series.seriesType ?? chart.type) === "line");
  const pScatter = primary.filter(({ series }) => (series.seriesType ?? chart.type) === "scatter");
  const sScatter = secondary.filter(
    ({ series }) => (series.seriesType ?? chart.type) === "scatter",
  );
  const scatterXRange = resolveScatterXRange(chart, [...pScatter, ...sScatter]);
  const isPureLine =
    pBars.length === 0 &&
    sBars.length === 0 &&
    pLines.length === 0 &&
    sLines.length === 0 &&
    chart.type === "line";
  const hasSecondary =
    !horizontal &&
    Boolean(chart.hasSecondaryAxis || chart.series.some((s) => s.axis === "secondary"));
  const valFmt = resolveSeriesFmt(chart.valAxis?.numFmt, primary.length > 0 ? primary : indexed);
  const secValFmt = resolveSeriesFmt(chart.secondaryValAxis?.numFmt, secondary);
  return {
    horizontal,
    stacked,
    percentStacked,
    primaryRange,
    secondaryRange,
    primaryBars: pBars,
    secondaryBars: sBars,
    ...(scatterXRange
      ? { scatterXRange, primaryScatters: pScatter, secondaryScatters: sScatter }
      : {}),
    primaryAreas: primary.filter(({ series }) => (series.seriesType ?? chart.type) === "area"),
    secondaryAreas: secondary.filter(({ series }) => (series.seriesType ?? chart.type) === "area"),
    primaryLines: isPureLine ? primary : pLines,
    secondaryLines: sLines,
    ...(valFmt ? { valFmt } : {}),
    ...(secValFmt ? { secValFmt } : {}),
    hasSecondary,
  };
}

/** Computes contiguous line point segments aligned to category slot centers in top-down coords. */
export function computeLineSegments(
  item: IndexedChartSeries,
  range: ValueRange,
  plot: PlotRect,
  catCount: number,
  midCategory = false,
  reversed = false,
): ChartLinePoint[][] {
  const values = item.plotValues ?? item.series.values;
  if (values.length === 0) return [];
  const slotCount = Math.max(values.length, catCount);
  const segments: ChartLinePoint[][] = [];
  let current: ChartLinePoint[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === undefined || !Number.isFinite(v) || (range.logBase && v <= 0)) {
      if (item.spanBlanks && (v === undefined || !Number.isFinite(v))) continue;
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    current.push({
      index: i,
      x: categoryPointX(plot, i, slotCount, midCategory, reversed),
      y: valueAxisCoordinate(plot, range, v, false),
      v,
      rawV: item.series.values[i] ?? v,
    });
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

/** Computes pie center, radius, and slice angles matching viewer Canvas and PDF vector output. */
export function computePieGeometry(chart: OoxmlChart, plot: PlotRect): ChartPieGeometry | null {
  const series = chart.series[0];
  const rawValues = series?.values ?? [];
  const values = rawValues.map((v) => (Number.isFinite(v) ? Math.abs(v) : 0));
  const total = values.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return null;
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const explosions = values.map(
    (_, i) => (series?.pointExplosions?.[i] ?? series?.explosion ?? 0) / 100,
  );
  const outerRadius = Math.max(8, Math.min(plot.w, plot.h) / 2 - 4);
  const radius = outerRadius / (1 + Math.max(0, ...explosions));
  const slices: ChartPieSlice[] = [];
  let angle = ((chart.firstSliceAngle ?? 0) * Math.PI) / 180 - Math.PI / 2;
  for (let i = 0; i < values.length; i++) {
    const value = values[i] ?? 0;
    const sliceAngle = (value / total) * Math.PI * 2;
    const color = resolvePointColor(series, i);
    const displacement = radius * (explosions[i] ?? 0);
    const center = angle + sliceAngle / 2;
    slices.push({
      index: i,
      startAngle: angle,
      endAngle: angle + sliceAngle,
      sliceAngle,
      offsetX: displacement * Math.cos(center),
      offsetY: displacement * Math.sin(center),
      color,
      rawValue: rawValues[i] ?? value,
      value,
      showVal: Boolean(series?.showVal),
      light: isLightHex(color),
    });
    angle += sliceAngle;
  }
  return {
    cx,
    cy,
    radius,
    slices,
    ...(series?.valueFormatCode ? { valueFormatCode: series.valueFormatCode } : {}),
  };
}
