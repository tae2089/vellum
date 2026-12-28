import type { OoxmlChartSeries } from "../office-chart-parser.js";

export function parseSeriesOrder(xml: string): number | undefined {
  const raw = /<c:order\b[^>]*\bval\s*=\s*["']([0-9]+)["']/.exec(xml)?.[1];
  const order = Number(raw);
  return order <= 0xffffffff ? order : undefined;
}

export function sortOrderedSeries(series: OoxmlChartSeries[]): OoxmlChartSeries[] {
  if (!series.some((s) => s.order !== undefined)) return series;
  return series
    .map((item, index) => ({ item, order: item.order ?? index }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);
}
