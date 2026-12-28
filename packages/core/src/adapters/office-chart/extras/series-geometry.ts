import type { PlotRect, ValueRange } from "../../office-chart-axes.js";
import { computeBarGroupGeometry } from "../../office-chart-bar-geometry.js";
import type {
  ChartBarRect,
  ChartCartesianPlan,
  IndexedChartSeries,
} from "../../office-chart-geometry.js";
import { resolveSeriesColor } from "../../office-chart-legend.js";
import { axisValueFraction, categoryPointX, valueAxisCoordinate } from "../axis-crossing.js";
import type { OoxmlChart } from "../chart-types.js";

/** Where one plotted series lies: its categories along one axis and its values along the other. */
export interface SeriesGeometry {
  horizontal: boolean;
  values: readonly number[];
  /** Where each value lies along the other axis: its X value, or its category counted from 1. */
  xs: readonly number[];
  /** True when that axis is a number axis, as of a scatter chart. */
  numericX: boolean;
  /** Coordinate of such a position. */
  along(x: number): number;
  color: string;
  /** Coordinate on the category axis of the (possibly fractional) zero-based category. */
  category(index: number): number;
  /** Coordinate on the value axis. */
  value(v: number): number;
  /** Where the point or bar end of a category is drawn, which stacking moves from its value. */
  tip(index: number): number;
}

function findSeries(plan: ChartCartesianPlan, seriesIndex: number) {
  const groups = [
    { items: plan.primaryBars, range: plan.primaryRange, bars: true },
    { items: plan.secondaryBars, range: plan.secondaryRange, bars: true },
    { items: plan.primaryLines, range: plan.primaryRange, bars: false },
    { items: plan.secondaryLines, range: plan.secondaryRange, bars: false },
  ];
  for (const { items, range, bars } of groups) {
    const at = items.findIndex((item) => (item.series.index ?? item.colorIndex) === seriesIndex);
    const item = items[at];
    if (item && range) return { item, items, range, bars, at };
  }
  return undefined;
}

/** The centers of a series' own bars, extended evenly to any category. */
function barCategories(
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  found: { items: IndexedChartSeries[]; range: ValueRange; at: number },
): { category: (index: number) => number; tips: Map<number, ChartBarRect> } | undefined {
  const { bars } = computeBarGroupGeometry(
    found.items,
    found.range,
    plot,
    plan.horizontal,
    plan.stacked,
    plan.percentStacked,
    { categoryOrientation: chart.catAxis?.orientation ?? "minMax" },
  );
  const own = bars.filter((bar) => bar.seriesIndex === found.at);
  const centers = own.map((bar) => ({
    at: bar.categoryIndex,
    center: plan.horizontal ? bar.y + bar.h / 2 : bar.x + bar.w / 2,
  }));
  const first = centers[0];
  const last = centers.at(-1);
  if (!first || !last || first.at === last.at) return undefined;
  const step = (last.center - first.center) / (last.at - first.at);
  return {
    category: (index) => first.center + (index - first.at) * step,
    tips: new Map(own.map((bar) => [bar.categoryIndex, bar])),
  };
}

function lineCategories(chart: OoxmlChart, plot: PlotRect): (index: number) => number {
  const count = Math.max(
    1,
    ...chart.series.map((series) => Math.max(series.values.length, series.categories.length)),
  );
  const midCategory = chart.type === "line" && chart.valAxis?.crossBetween === "midCat";
  const reversed = chart.catAxis?.orientation === "maxMin";
  return (index) => categoryPointX(plot, index, count, midCategory, reversed);
}

/** A scatter series lies by its X values on the number axis of its group (#3732). */
function scatterGeometry(
  plan: ChartCartesianPlan,
  plot: PlotRect,
  seriesIndex: number,
): SeriesGeometry | undefined {
  const groups = [
    { items: plan.primaryScatters ?? [], range: plan.primaryRange },
    { items: plan.secondaryScatters ?? [], range: plan.secondaryRange },
  ];
  const own = (item: IndexedChartSeries) => (item.series.index ?? item.colorIndex) === seriesIndex;
  const found = groups.find(({ items }) => items.some(own));
  const item = found?.items.find(own);
  // Plans with more than one X axis list them as groups.
  const grouped = plan as {
    scatterXGroups?: Array<{ items: IndexedChartSeries[]; range: ValueRange }>;
  };
  const xRange =
    grouped.scatterXGroups?.find((group) => group.items.some(own))?.range ?? plan.scatterXRange;
  const range = found?.range;
  if (!item || !range || !xRange) return undefined;
  const xs = item.series.xValues ?? [];
  const along = (x: number) => plot.x + axisValueFraction(xRange, x) * plot.w;
  const value = (v: number) => valueAxisCoordinate(plot, range, v, false);
  return {
    horizontal: false,
    numericX: true,
    values: item.series.values,
    xs,
    along,
    color: resolveSeriesColor(item.series, item.colorIndex),
    category: (index) => along(xs[index] ?? Number.NaN),
    value,
    tip: (index) => value(item.series.values[index] ?? Number.NaN),
  };
}

export function seriesGeometry(
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  seriesIndex: number,
): SeriesGeometry | undefined {
  const found = findSeries(plan, seriesIndex);
  if (!found) return scatterGeometry(plan, plot, seriesIndex);
  const barred = found.bars ? barCategories(chart, plan, plot, found) : undefined;
  const category = found.bars ? barred?.category : lineCategories(chart, plot);
  if (!category) return undefined;
  const horizontal = found.bars && plan.horizontal;
  const value = (v: number) => valueAxisCoordinate(plot, found.range, v, horizontal);
  const drawn = found.item.plotValues ?? found.item.series.values;
  return {
    horizontal,
    numericX: false,
    values: found.item.series.values,
    xs: found.item.series.values.map((_, i) => i + 1),
    along: (x) => category(x - 1),
    color: resolveSeriesColor(found.item.series, found.item.colorIndex),
    category,
    value,
    tip: (index) => {
      const bar = barred?.tips.get(index);
      if (!bar) return value(drawn[index] ?? Number.NaN);
      // `barStart` is the smaller coordinate; a positive bar ends where the values grow.
      return bar.isPos === value(1) > value(0) ? bar.barEnd : bar.barStart;
    },
  };
}
