import { getXmlAttr } from "../office-xml-attributes.js";
import type { OoxmlChart } from "./chart-types.js";
import { type ChartXmlChild, chartChildValue, readChartChildren } from "./chart-xml-children.js";
import { parseManualChartLayout } from "./manual-layout.js";
import { parseUnsignedChartVal } from "./series-order.js";

function hasDeleteFlag(children: readonly ChartXmlChild[]): boolean {
  const node = children.find(({ localName }) => localName === "delete");
  if (!node) return false;
  const value = getXmlAttr(node.attrs, "val")?.toLowerCase();
  return !value || value === "1" || value === "true";
}

/** Bare plot snippets retain the default legend. A full chart controls its own visibility. */
export function parseLegendMeta(
  xml: string,
): Pick<OoxmlChart, "showLegend" | "legendPos" | "deletedLegendEntries" | "legendLayout"> {
  const roots = readChartChildren(xml);
  const chartSpace = roots.find(({ localName }) => localName === "chartSpace");
  const rootScopes = chartSpace ? [chartSpace.attrs] : [];
  const chart = (chartSpace ? readChartChildren(chartSpace.body, rootScopes) : roots).find(
    ({ localName }) => localName === "chart",
  );
  if (!chart) return {};
  const chartScopes = [chart.attrs, ...rootScopes];
  const legend = readChartChildren(chart.body, chartScopes).find(
    ({ localName }) => localName === "legend",
  );
  if (!legend) return { showLegend: false };
  const legendScopes = [legend.attrs, ...chartScopes];
  const children = readChartChildren(legend.body, legendScopes);
  if (hasDeleteFlag(children)) return { showLegend: false };

  const deletedLegendEntries: number[] = [];
  for (const entry of children) {
    if (entry.localName !== "legendEntry") continue;
    const settings = readChartChildren(entry.body, [entry.attrs, ...legendScopes]);
    if (!hasDeleteFlag(settings)) continue;
    const index = parseUnsignedChartVal(
      settings.find(({ localName }) => localName === "idx")?.attrs ?? "",
    );
    if (index !== undefined) deletedLegendEntries.push(index);
  }
  const pos = chartChildValue(children, "legendPos");
  const legendLayout = parseManualChartLayout(legend.body);
  return {
    ...(pos ? { legendPos: pos } : {}),
    ...(legendLayout ? { legendLayout } : {}),
    ...(deletedLegendEntries.length > 0 ? { deletedLegendEntries } : {}),
  };
}
