import {
  type CategoryLabelLayout,
  computeAxisRange,
  drawHorizontalAxes,
  drawVerticalAxes,
  isHorizontalBar,
  isStackedGrouping,
  type PlotRect,
  planCategoryLabelLayout,
  type ValueRange,
} from "./office-chart-axes.js";
import { drawChartLegend, resolveLegendItems, shouldShowLegend } from "./office-chart-legend.js";
import type { OoxmlChart } from "./office-chart-parser.js";
import {
  type IndexedSeries,
  renderBarGroup,
  renderPieSeries,
  strokeSeriesLine,
} from "./office-chart-series-render.js";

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

function computeSidePadding(
  chart: OoxmlChart,
  isBoxedPlot: boolean,
  horizontal: boolean,
  hasSecondary: boolean,
): { padLeft: number; padRight: number } {
  if (!isBoxedPlot) return { padLeft: 16, padRight: 14 };
  const valTitlePad = chart.valAxis?.title && !horizontal ? 14 : 0;
  const secTitlePad = chart.secondaryValAxis?.title ? 14 : 0;
  return {
    padLeft: (horizontal ? 52 : 36) + valTitlePad,
    padRight: hasSecondary ? 38 + secTitlePad : 14,
  };
}

function computeBottomPadding(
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
    baseBot + extraLabelBot + extraTitleBot,
  );
}

function resolvePlotPadding(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  cats: readonly string[],
  bounds: { x: number; y: number; width: number; height: number },
  hasLegend: boolean,
  hasSecondary: boolean,
  catFmt?: string,
): { plot: PlotRect; catLayout?: CategoryLabelLayout } {
  const isBoxedPlot = chart.type !== "pie" && chart.type !== "unsupported";
  const horizontal = isHorizontalBar(chart);
  const padTop = chart.title ? 24 : 12;
  const { padLeft, padRight } = computeSidePadding(chart, isBoxedPlot, horizontal, hasSecondary);
  const plotW = Math.max(20, bounds.width - padLeft - padRight);
  const catLayout =
    isBoxedPlot && !horizontal
      ? planCategoryLabelLayout(cats, plotW, catFmt, chart.date1904 ?? false, ctx)
      : undefined;
  const padBot = computeBottomPadding(
    chart,
    isBoxedPlot,
    horizontal,
    hasLegend,
    bounds.height,
    catLayout,
  );
  return {
    plot: {
      x: bounds.x + padLeft,
      y: bounds.y + padTop,
      w: plotW,
      h: Math.max(20, bounds.height - padTop - padBot),
    },
    ...(catLayout ? { catLayout } : {}),
  };
}

function buildAxisOptions(
  chart: OoxmlChart,
  bounds: { x: number; y: number; width: number; height: number },
  hasLegend: boolean,
  catFmt: string | undefined,
  valFmt: string | undefined,
  secValFmt: string | undefined,
  catLayout: CategoryLabelLayout | undefined,
) {
  return {
    ...(catFmt ? { catFmt } : {}),
    ...(valFmt ? { valFmt } : {}),
    ...(secValFmt ? { secValFmt } : {}),
    date1904: chart.date1904 ?? false,
    ...(chart.catAxis?.title ? { catTitle: chart.catAxis.title } : {}),
    ...(chart.valAxis?.title ? { valTitle: chart.valAxis.title } : {}),
    ...(chart.secondaryValAxis?.title ? { secValTitle: chart.secondaryValAxis.title } : {}),
    bounds,
    hasLegend,
    ...(catLayout ? { catLayout } : {}),
  };
}

function renderLinesForAxis(
  ctx: CanvasRenderingContext2D,
  lines: readonly IndexedSeries[],
  range: ValueRange,
  plot: PlotRect,
  catCount: number,
  defaultFmt: string | undefined,
): void {
  const drawMarkers = catCount > 0;
  for (const item of lines) {
    strokeSeriesLine(
      ctx,
      item,
      range,
      plot,
      catCount,
      drawMarkers,
      item.series.valueFormatCode ?? defaultFmt,
    );
  }
}

function resolveSeriesFormat(
  axisFmt: string | undefined,
  items: readonly IndexedSeries[],
): string | undefined {
  return axisFmt ?? items.find((it) => it.series.valueFormatCode)?.series.valueFormatCode;
}

function renderCartesianPlot(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
  bounds: { x: number; y: number; width: number; height: number },
  hasLegend: boolean,
  cats: readonly string[],
  catFmt: string | undefined,
  catLayout: CategoryLabelLayout | undefined,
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
  const pSeries = primary.length > 0 ? primary.map((it) => it.series) : chart.series;
  const sSeries = secondary.map((it) => it.series);
  const pRange = computeAxisRange(pSeries, stacked, percentStacked, chart.type, chart.valAxis);
  const sRange =
    sSeries.length > 0
      ? computeAxisRange(sSeries, stacked, percentStacked, chart.type, chart.secondaryValAxis)
      : null;
  const valFmt = resolveSeriesFormat(chart.valAxis?.numFmt, primary.length > 0 ? primary : indexed);
  const secValFmt = resolveSeriesFormat(chart.secondaryValAxis?.numFmt, secondary);
  const axisOpts = buildAxisOptions(chart, bounds, hasLegend, catFmt, valFmt, secValFmt, catLayout);

  if (horizontal) drawHorizontalAxes(ctx, cats, pRange, percentStacked, plot, axisOpts);
  else drawVerticalAxes(ctx, cats, pRange, sRange, percentStacked, plot, axisOpts);

  const pBars = primary.filter((it) => (it.series.seriesType ?? chart.type) === "bar");
  const sBars = secondary.filter((it) => (it.series.seriesType ?? chart.type) === "bar");
  const pLines = primary.filter((it) => (it.series.seriesType ?? chart.type) === "line");
  const sLines = secondary.filter((it) => (it.series.seriesType ?? chart.type) === "line");
  renderBarGroup(ctx, pBars, pRange, plot, horizontal, stacked, percentStacked, valFmt);
  if (sRange) {
    renderBarGroup(ctx, sBars, sRange, plot, horizontal, stacked, percentStacked, secValFmt);
  }
  if (horizontal) return;
  const isPureLine =
    pBars.length === 0 &&
    sBars.length === 0 &&
    pLines.length === 0 &&
    sLines.length === 0 &&
    chart.type === "line";
  renderLinesForAxis(ctx, isPureLine ? primary : pLines, pRange, plot, cats.length, valFmt);
  if (sRange) renderLinesForAxis(ctx, sLines, sRange, plot, cats.length, secValFmt);
}

/** Renders a parsed OOXML chart onto a 2D Canvas with pie category legend, series/slice colors, axis bounds/titles/formats, data labels, wrapped/rotated category labels, and aligned line points. */
export function renderOoxmlChartToCanvas(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  bounds: { x: number; y: number; width: number; height: number },
): void {
  const legendItems = resolveLegendItems(chart);
  const hasLegend = shouldShowLegend(chart, legendItems);
  const horizontal = isHorizontalBar(chart);
  const hasSecondary =
    !horizontal &&
    Boolean(chart.hasSecondaryAxis || chart.series.some((s) => s.axis === "secondary"));
  const catSeries = chart.series.find((s) => s.categories.length > 0);
  const cats = catSeries?.categories ?? [];
  const catFmt = chart.catAxis?.numFmt ?? catSeries?.categoryFormatCode;
  const { plot, catLayout } = resolvePlotPadding(
    ctx,
    chart,
    cats,
    bounds,
    hasLegend,
    hasSecondary,
    catFmt,
  );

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
  else renderCartesianPlot(ctx, chart, plot, bounds, hasLegend, cats, catFmt, catLayout);
  if (hasLegend) {
    const lx = chart.type === "pie" ? bounds.x + 12 : plot.x;
    const lw = chart.type === "pie" ? Math.max(20, bounds.width - 24) : plot.w;
    drawChartLegend(ctx, legendItems, lx, bounds.y + bounds.height - 10, lw);
  }
  ctx.restore();
}
