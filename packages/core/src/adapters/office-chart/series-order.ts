import type { OoxmlChartSeries } from "../office-chart-parser.js";
import { matchBalancedTags } from "../office-xml-balance.js";

export function parseUnsignedChartVal(attributes: string): number | undefined {
  const raw = /\bval\s*=\s*["']([0-9]+)["']/.exec(attributes)?.[1];
  const value = Number(raw);
  return value <= 0xffffffff ? value : undefined;
}

export function parseSeriesOrdering(xml: string): Pick<OoxmlChartSeries, "index" | "order"> {
  const nodes = matchBalancedTags(xml, ["c:idx", "c:order", "c:dPt", "c:dLbls", "c:extLst"]);
  const index = parseUnsignedChartVal(nodes.find((n) => n.tag === "c:idx")?.attrs ?? "");
  const order = parseUnsignedChartVal(nodes.find((n) => n.tag === "c:order")?.attrs ?? "");
  return {
    ...(index !== undefined ? { index } : {}),
    ...(order !== undefined ? { order } : {}),
  };
}

export function sortOrderedSeries(series: OoxmlChartSeries[]): OoxmlChartSeries[] {
  if (!series.some((s) => s.order !== undefined)) return series;
  return series
    .map((item, index) => ({ item, order: item.order ?? index }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);
}
