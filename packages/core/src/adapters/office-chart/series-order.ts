import type { OoxmlChartSeries } from "../office-chart-parser.js";
import { getXmlAttr } from "../office-xml-attributes.js";
import { readChartChildren } from "./chart-xml-children.js";

export function parseUnsignedChartVal(attributes: string): number | undefined {
  const raw = getXmlAttr(attributes, "val");
  if (raw === null || !/^[0-9]+$/.test(raw)) return undefined;
  const value = Number(raw);
  return value <= 0xffffffff ? value : undefined;
}

export function parseSeriesOrdering(
  xml: string,
  scopes: readonly string[],
): Pick<OoxmlChartSeries, "index" | "order"> {
  const nodes = readChartChildren(xml, scopes);
  const index = parseUnsignedChartVal(nodes.find((n) => n.localName === "idx")?.attrs ?? "");
  const order = parseUnsignedChartVal(nodes.find((n) => n.localName === "order")?.attrs ?? "");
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
