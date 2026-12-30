import type { OoxmlChart } from "./chart-types.js";

/** Adds chart part context without describing a partially rendered chart as skipped. */
export function formatChartWarnings(chart: OoxmlChart, path?: string): string[] {
  const label = chart.type === "unsupported" ? "Chart skipped" : "Chart";
  const prefix = path ? `${label} (${path})` : label;
  return (chart.warnings ?? []).map((reason) => `${prefix}: ${reason}`);
}
