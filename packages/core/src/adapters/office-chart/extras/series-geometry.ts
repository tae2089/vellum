import type { PlotRect, ValueRange } from "../../office-chart-axes.js";
import { computeBarGroupGeometry } from "../../office-chart-bar-geometry.js";
import type { ChartCartesianPlan, IndexedChartSeries } from "../../office-chart-geometry.js";
import { resolveSeriesColor } from "../../office-chart-legend.js";
import { categoryPointX, valueAxisCoordinate } from "../axis-crossing.js";
import type { OoxmlChart } from "../chart-types.js";

/** Where one plotted series lies: its categories along one axis and its values along the other. */
export interface SeriesGeometry {
  horizontal: boolean;
  values: readonly number[];
  color: string;
  /** Coordinate on the category axis of the (possibly fractional) zero-based category. */
  category(index: number): number;
  /** Coordinate on the value axis. */
  value(v: number): number;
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
): ((index: number) => number) | undefined {
  const { bars } = computeBarGroupGeometry(
    found.items,
    found.range,
    plot,
    plan.horizontal,
    plan.stacked,
    plan.percentStacked,
    { categoryOrientation: chart.catAxis?.orientation ?? "minMax" },
  );
  const centers = bars
    .filter((bar) => bar.seriesIndex === found.at)
    .map((bar) => ({
      at: bar.categoryIndex,
      center: plan.horizontal ? bar.y + bar.h / 2 : bar.x + bar.w / 2,
    }));
  const first = centers[0];
  const last = centers.at(-1);
  if (!first || !last || first.at === last.at) return undefined;
  const step = (last.center - first.center) / (last.at - first.at);
  return (index) => first.center + (index - first.at) * step;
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

export function seriesGeometry(
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  seriesIndex: number,
): SeriesGeometry | undefined {
  const found = findSeries(plan, seriesIndex);
  if (!found) return undefined;
  const category = found.bars
    ? barCategories(chart, plan, plot, found)
    : lineCategories(chart, plot);
  if (!category) return undefined;
  const horizontal = found.bars && plan.horizontal;
  return {
    horizontal,
    values: found.item.series.values,
    color: resolveSeriesColor(found.item.series, found.item.colorIndex),
    category,
    value: (v) => valueAxisCoordinate(plot, found.range, v, horizontal),
  };
}
