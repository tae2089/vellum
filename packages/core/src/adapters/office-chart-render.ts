import { resolveValueCrossing, valueAxisCoordinate } from "./office-chart/axis-crossing.js";
import { reserveAxisTickPadding } from "./office-chart/axis-title-padding.js";
import { drawChartFrame } from "./office-chart/chart-frame.js";
import { chartExtrasSpace, drawChartExtras } from "./office-chart/extras/index.js";
import {
  drawHorizontalChartLineOverlay,
  withHorizontalLineOverlay,
} from "./office-chart/horizontal-line-overlay.js";
import {
  type LegendPlacement,
  legendColumnWidth,
  planLegendPlacement,
  reserveLegendColumn,
} from "./office-chart/legend-placement.js";
import { manualPlotWidth } from "./office-chart/manual-layout.js";
import { chartNotice } from "./office-chart/plot-support.js";
import {
  categorySeriesForPlot,
  drawAdditionalCartesianPlots,
  scatterAxisTopSpace,
} from "./office-chart/plots/cartesian-plots.js";
import { drawChartTitle, planChartTitle } from "./office-chart/title-layout.js";
import {
  type AxisDrawOptions,
  type CategoryLabelLayout,
  drawHorizontalAxes,
  drawVerticalAxes,
  isHorizontalBar,
  type PlotRect,
  planCategoryLabelLayout,
  type ValueRange,
} from "./office-chart-axes.js";
import {
  type ChartBounds,
  type ChartCartesianPlan,
  computeChartPlotRect,
  computeChartSidePadding,
  resolveChartCartesianPlan,
  resolveUnsupportedChartLabel,
} from "./office-chart-geometry.js";
import { reserveRotatedCategoryPadding } from "./office-chart-labels.js";
import {
  type ChartLegendItem,
  drawChartLegend,
  resolveLegendItems,
  shouldShowLegend,
} from "./office-chart-legend.js";
import type { OoxmlChart, OoxmlChartAxis, OoxmlChartSeries } from "./office-chart-parser.js";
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
  ctx.fillText(resolveUnsupportedChartLabel(chart), plot.x + plot.w / 2, plot.y + plot.h / 2);
  ctx.textAlign = "left";
}

function drawChartNotice(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  text: string,
  extraTop: number,
): void {
  if (bounds.height < 16 || bounds.width < 16) return;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#92400e";
  ctx.font = "bold 11px system-ui, sans-serif";
  ctx.fillText(
    text,
    bounds.x + bounds.width / 2,
    bounds.y + Math.min(extraTop + 3, bounds.height - 12),
    bounds.width - 8,
  );
  ctx.restore();
}

function hideTickLabels(axis?: OoxmlChartAxis): boolean {
  return axis?.deleted === true || axis?.tickLblPos === "none";
}

function resolvePlotPadding(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  cats: readonly string[],
  bounds: ChartBounds,
  hasLegend: boolean,
  hasSecondary: boolean,
  catFmt?: string,
  plan?: ChartCartesianPlan,
  legendItems: readonly ChartLegendItem[] = [],
  titleExtra = 0,
  categoryLevels?: string[][],
  extrasBottom = 0,
): { plot: PlotRect; catLayout?: CategoryLabelLayout; legendPlacement?: LegendPlacement } {
  const isBoxedPlot = chart.type !== "pie" && chart.type !== "unsupported";
  const horizontal = isHorizontalBar(chart);
  const baseSide = computeChartSidePadding(chart, isBoxedPlot, horizontal, hasSecondary);
  const ticks = plan ? reserveAxisTickPadding(ctx, chart, plan, baseSide, bounds.width) : baseSide;
  const column =
    hasLegend && !chart.legendLayout
      ? legendColumnWidth(ctx, legendItems, bounds, chart.legendPos)
      : 0;
  const side = reserveLegendColumn(ticks, column, chart.legendPos);
  const fallbackW = Math.max(20, bounds.width - side.padLeft - side.padRight);
  const plotW = chart.plotLayout
    ? manualPlotWidth(chart.plotLayout, bounds, {
        x: bounds.x + side.padLeft,
        y: 0,
        w: fallbackW,
        h: 0,
      }).w
    : fallbackW;
  const catLayout =
    isBoxedPlot && !horizontal && !hideTickLabels(chart.catAxis)
      ? planCategoryLabelLayout(
          cats,
          plotW,
          catFmt,
          chart.date1904 ?? false,
          ctx,
          chart.catAxis?.tickLblSkip,
          chart.catAxis?.tickLabelRotation,
          categoryLevels,
        )
      : undefined;
  const finalSide = reserveRotatedCategoryPadding(catLayout, side, bounds.width);
  const legendPlacement = hasLegend
    ? planLegendPlacement(ctx, chart, bounds, legendItems, finalSide, column, titleExtra)
    : undefined;
  return {
    ...(legendPlacement ? { legendPlacement } : {}),
    plot: computeChartPlotRect(
      chart,
      bounds,
      legendPlacement?.extraBottom !== undefined,
      hasSecondary,
      catLayout,
      {
        ...finalSide,
        legendExtraBottom: (legendPlacement?.extraBottom ?? 0) + extrasBottom,
        legendExtraTop: titleExtra + (legendPlacement?.extraTop ?? 0),
      },
    ),
    ...(catLayout ? { catLayout } : {}),
  };
}

function buildAxisOptions(
  chart: OoxmlChart,
  bounds: ChartBounds,
  hasLegend: boolean,
  catFmt: string | undefined,
  valFmt: string | undefined,
  secValFmt: string | undefined,
  catLayout: CategoryLabelLayout | undefined,
  legendExtraBottom: number | undefined,
): AxisDrawOptions {
  return {
    ...(catFmt ? { catFmt } : {}),
    ...(valFmt ? { valFmt } : {}),
    ...(secValFmt ? { secValFmt } : {}),
    date1904: chart.date1904 ?? false,
    hideCategoryLabels: hideTickLabels(chart.catAxis),
    categoryOrientation: chart.catAxis?.orientation ?? "minMax",
    categoryAxis: chart.catAxis,
    midCategory: chart.type === "line" && chart.valAxis?.crossBetween === "midCat",
    valueAxis: chart.valAxis,
    secondaryValueAxis: chart.secondaryValAxis,
    hideValueLabels: hideTickLabels(chart.valAxis),
    hideSecondaryValueLabels: hideTickLabels(chart.secondaryValAxis),
    ...(chart.catAxis?.title ? { catTitle: chart.catAxis.title } : {}),
    ...(chart.valAxis?.title ? { valTitle: chart.valAxis.title } : {}),
    ...(chart.secondaryValAxis?.title ? { secValTitle: chart.secondaryValAxis.title } : {}),
    bounds,
    hasLegend,
    legendExtraBottom,
    textColor: chart.textAppearance?.color,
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
  midCategory = false,
  reversed = false,
  dropTo?: number,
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
      midCategory,
      reversed,
      dropTo,
    );
  }
}

function renderCartesianPlot(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
  bounds: ChartBounds,
  hasLegend: boolean,
  cats: readonly string[],
  catFmt: string | undefined,
  catLayout: CategoryLabelLayout | undefined,
  plan: ChartCartesianPlan,
  legendExtraBottom?: number,
): void {
  const axisOpts = buildAxisOptions(
    chart,
    bounds,
    hasLegend,
    catFmt,
    plan.valFmt,
    plan.secValFmt,
    catLayout,
    legendExtraBottom,
  );
  if (plan.horizontal) {
    drawHorizontalAxes(ctx, cats, plan.primaryRange, plan.percentStacked, plot, axisOpts);
  } else {
    drawVerticalAxes(
      ctx,
      cats,
      plan.primaryRange,
      plan.secondaryRange,
      plan.percentStacked,
      plot,
      axisOpts,
    );
  }
  drawAdditionalCartesianPlots(ctx, chart, plan, plot, cats.length, axisOpts);
  renderBarGroup(
    ctx,
    plan.primaryBars,
    plan.primaryRange,
    plot,
    plan.horizontal,
    plan.stacked,
    plan.percentStacked,
    plan.valFmt,
    {
      categoryOrientation: axisOpts.categoryOrientation,
      ...(chart.catAxis ? { categoryAxis: chart.catAxis } : {}),
      date1904: chart.date1904 ?? false,
    },
  );
  if (plan.secondaryRange) {
    renderBarGroup(
      ctx,
      plan.secondaryBars,
      plan.secondaryRange,
      plot,
      plan.horizontal,
      plan.stacked,
      plan.percentStacked,
      plan.secValFmt,
      { categoryOrientation: axisOpts.categoryOrientation, date1904: chart.date1904 ?? false },
    );
  }
  if (plan.horizontal) {
    if (plan.verticalOverlay)
      drawHorizontalChartLineOverlay(ctx, chart, plot, bounds, plan.verticalOverlay);
    return;
  }
  const crossing = resolveValueCrossing(plan.primaryRange, chart.catAxis);
  const dropTo =
    crossing === undefined
      ? plot.y + plot.h
      : valueAxisCoordinate(plot, plan.primaryRange, crossing, false);
  renderLinesForAxis(
    ctx,
    plan.primaryLines,
    plan.primaryRange,
    plot,
    cats.length,
    plan.valFmt,
    axisOpts.midCategory,
    axisOpts.categoryOrientation === "maxMin",
    dropTo,
  );
  if (plan.secondaryRange) {
    renderLinesForAxis(
      ctx,
      plan.secondaryLines,
      plan.secondaryRange,
      plot,
      cats.length,
      plan.secValFmt,
      axisOpts.midCategory,
      axisOpts.categoryOrientation === "maxMin",
      dropTo,
    );
  }
}

/** Fallback names for ordinary category slots when no category list was saved. */
function defaultCategoryNames(chart: OoxmlChart, series: readonly OoxmlChartSeries[]): string[] {
  if (chart.type === "pie" || chart.type === "unsupported") return [];
  const count = Math.max(0, ...series.map((item) => item.values.length));
  return Array.from({ length: count }, (_, index) => String(index + 1));
}

/** Renders a parsed OOXML chart onto a 2D Canvas with pie category legend, series/slice colors, axis bounds/titles/formats, data labels, wrapped/rotated category labels, and aligned line points. */
export function renderOoxmlChartToCanvas(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  bounds: { x: number; y: number; width: number; height: number },
): void {
  const legendItems = resolveLegendItems(chart);
  const hasLegend = shouldShowLegend(chart, legendItems);
  const plan =
    chart.type === "pie" || chart.type === "unsupported"
      ? undefined
      : withHorizontalLineOverlay(chart, resolveChartCartesianPlan(chart));
  const hasSecondary = plan?.hasSecondary ?? false;
  const categorySeries = categorySeriesForPlot(chart, plan);
  const catSeries = categorySeries.find((series) => series.categories.some(Boolean));
  const cats = catSeries?.categories ?? defaultCategoryNames(chart, categorySeries);
  const catFmt = catSeries ? (chart.catAxis?.numFmt ?? catSeries.categoryFormatCode) : undefined;
  const titleLayout = planChartTitle(ctx, chart.title, bounds, chart.textAppearance);
  const notice = chartNotice(chart);
  const extrasBottom = chartExtrasSpace(chart, bounds);
  const noticeTop = chart.title ? titleLayout.extraTop + 24 : 0;
  const { plot, catLayout, legendPlacement } = resolvePlotPadding(
    ctx,
    chart,
    cats,
    bounds,
    hasLegend,
    hasSecondary,
    catFmt,
    plan,
    legendItems,
    titleLayout.extraTop + (notice ? 15 : 0) + scatterAxisTopSpace(chart, plan),
    catSeries?.categoryLevels,
    extrasBottom,
  );

  ctx.save();
  drawChartFrame(ctx, bounds, chart.frame);
  if (bounds.height < 90 && typeof ctx.clip === "function" && typeof ctx.rect === "function") {
    ctx.beginPath();
    ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height);
    ctx.clip();
  }
  drawChartTitle(ctx, bounds, titleLayout);

  if (chart.type === "unsupported") drawUnsupportedChart(ctx, chart, plot);
  else if (chart.type === "pie") renderPieSeries(ctx, chart, plot);
  else if (plan)
    renderCartesianPlot(
      ctx,
      chart,
      plot,
      bounds,
      legendPlacement?.extraBottom !== undefined,
      cats,
      catFmt,
      catLayout,
      plan,
      (legendPlacement?.extraBottom ?? 0) + extrasBottom,
    );
  drawChartExtras(ctx, chart, plan, plot, bounds);
  if (legendPlacement) {
    const { layout, x, w, lastRowY } = legendPlacement;
    drawChartLegend(ctx, legendItems, x, lastRowY, w, layout, chart.textAppearance?.color);
  }
  if (notice) drawChartNotice(ctx, bounds, notice, noticeTop);
  ctx.restore();
}
