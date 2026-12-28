import type { IndexedChartSeries } from "../office-chart-geometry.js";
import type { OoxmlChartSeries } from "../office-chart-parser.js";

/** Produces cumulative coordinates without replacing the source numbers used in labels. */
export function stackChartLines(
  items: readonly IndexedChartSeries[],
  percent: boolean,
): IndexedChartSeries[] {
  const count = Math.max(0, ...items.map(({ series }) => series.values.length));
  const totals = new Float64Array(count);
  const accumulated = new Float64Array(count);
  if (percent) {
    for (const { series } of items)
      for (const [i, value] of series.values.entries()) {
        if (Number.isFinite(value)) totals[i] = (totals[i] ?? 0) + Math.abs(value);
      }
  }
  return items.map((item) => ({
    ...item,
    plotValues: item.series.values.map((value, index) => {
      if (!Number.isFinite(value)) return NaN;
      const denominator = totals[index] ?? 0;
      const next = percent ? (denominator > 0 ? (value / denominator) * 100 : 0) : value;
      const projected = (accumulated[index] ?? 0) + next;
      accumulated[index] = projected;
      return projected;
    }),
  }));
}

export function lineSeriesForAxis(item: IndexedChartSeries): OoxmlChartSeries {
  return item.plotValues ? { ...item.series, values: item.plotValues } : item.series;
}
