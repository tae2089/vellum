import type { matchBalancedTags } from "../office-xml-balance.js";
import type { OoxmlChart } from "./chart-types.js";

type Plots = ReturnType<typeof matchBalancedTags>;

/** Keep the compatible plot family; report anything that would otherwise silently drop. */
export function selectSupportedChartPlots(plots: Plots): { supported: Plots; omitted: string[] } {
  if (plots.length < 2) return { supported: plots, omitted: [] };
  const cartesian = plots.filter(({ tag }) => tag === "c:barChart" || tag === "c:lineChart");
  const horizontal = cartesian.some(
    ({ tag, body }) => tag === "c:barChart" && /<c:barDir\b[^>]*\bval\s*=\s*["']bar["']/.test(body),
  );
  const supported = horizontal ? cartesian.filter(({ tag }) => tag === "c:barChart") : cartesian;
  const kept = supported.length
    ? supported
    : plots.filter(({ tag }) => tag === "c:pieChart").slice(0, 1);
  if (!kept.length) return { supported: plots, omitted: [] };
  const omitted = [
    ...new Set(plots.filter((p) => !kept.includes(p)).map(({ tag }) => tag.slice(2))),
  ];
  return { supported: kept, omitted };
}

export function chartNotice(chart: OoxmlChart): string | undefined {
  return chart.omittedPlots?.length
    ? `Unsupported chart series: ${chart.omittedPlots.join(", ")}`
    : undefined;
}
