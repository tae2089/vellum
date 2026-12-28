import type { ChartCartesianPlan } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { OoxmlChart } from "./chart-types.js";

type Plots = ReturnType<typeof matchBalancedTags>;

/** Keep the compatible plot family; report anything that would otherwise silently drop. */
export function selectSupportedChartPlots(plots: Plots): { supported: Plots; omitted: string[] } {
  if (plots.length < 2) return { supported: plots, omitted: [] };
  const allowExtraPlot = !plots.some(isHorizontalBarPlot);
  const cartesian = plots.filter(
    ({ tag }) =>
      tag === "c:barChart" ||
      tag === "c:lineChart" ||
      (allowExtraPlot && (tag === "c:areaChart" || tag === "c:scatterChart")),
  );
  const kept = cartesian.length
    ? cartesian
    : plots.filter(({ tag }) => tag === "c:pieChart").slice(0, 1);
  if (!kept.length) return { supported: plots, omitted: [] };
  const omitted = [
    ...new Set(plots.filter((p) => !kept.includes(p)).map(({ tag }) => tag.slice(2))),
  ];
  return { supported: kept, omitted };
}

export function isHorizontalLineCombo(chart: OoxmlChart): boolean {
  return (
    chart.barDir === "bar" &&
    chart.series.some(({ seriesType }) => seriesType === "bar") &&
    chart.series.some(({ seriesType }) => seriesType === "line")
  );
}

function isHorizontalBarPlot({ tag, body }: Plots[number]): boolean {
  return tag === "c:barChart" && /<c:barDir\b[^>]*\bval\s*=\s*["\x27]bar["\x27]/.test(body);
}

export function horizontalComboPlots(plots: Plots): boolean {
  return plots.some(({ tag }) => tag === "c:lineChart") && plots.some(isHorizontalBarPlot);
}

export function unsupportedChartFeatures(xml: string, plotArea: string, plots: Plots): string[] {
  const features: string[] = [];
  if (plots.some(({ body }) => /<c:trendline(?:\s|\/?>)/.test(body))) features.push("trendline");
  if (plots.some(({ body }) => /<c:upDownBars(?:\s|\/?>)/.test(body)))
    features.push("up/down bars");
  if (matchBalancedTags(plotArea, ["c:dTable"])[0]) features.push("data table");
  if (plots.some(({ body }) => /<c:errBars(?:\s|\/?>)/.test(body))) features.push("error bars");
  const chartDrawing = matchBalancedTags(xml, [
    "c:userShapes",
    "c:chart",
    "c:plotArea",
    "c:extLst",
  ]).some(({ tag }) => tag === "c:userShapes");
  if (chartDrawing) features.push("user shapes");
  return features;
}

function unsupportedNotice(chart: OoxmlChart): string | undefined {
  const series = chart.omittedPlots ?? [];
  const features = chart.omittedFeatures ?? [];
  if (series.length && features.length)
    return `Unsupported chart content: ${[...series, ...features].join(", ")}`;
  if (series.length) return `Unsupported chart series: ${series.join(", ")}`;
  if (features.length) return `Unsupported chart features: ${features.join(", ")}`;
  return undefined;
}

export function chartNotice(chart: OoxmlChart, plan?: ChartCartesianPlan): string | undefined {
  const unsupported = unsupportedNotice(chart);
  const fallback =
    plan?.stacked &&
    ((chart.valAxis?.logBase && !plan.primaryRange.logBase) ||
      (chart.secondaryValAxis?.logBase && plan.secondaryRange && !plan.secondaryRange.logBase));
  if (!fallback) return unsupported;
  const label = "Log scale unavailable for this stacked chart";
  return unsupported ? `${unsupported} · ${label}` : label;
}
