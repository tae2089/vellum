import type { VellumLocale } from "../../i18n.js";
import type { PlotRect } from "../office-chart-axes.js";
import type { ChartBounds, ChartCartesianPlan } from "../office-chart-geometry.js";
import { getXmlAttr } from "../office-xml-attributes.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { OoxmlChart, OoxmlChartType } from "./chart-types.js";

export const CHART_PLOT_TAGS = [
  "c:barChart",
  "c:bar3DChart",
  "c:lineChart",
  "c:line3DChart",
  "c:pieChart",
  "c:pie3DChart",
  "c:doughnutChart",
  "c:areaChart",
  "c:area3DChart",
  "c:scatterChart",
  "c:bubbleChart",
  "c:radarChart",
] as const;

export function mapPlotTagToType(tag: string): { type: OoxmlChartType; unsupported?: string } {
  if (tag === "c:barChart" || tag === "c:bar3DChart") return { type: "bar" };
  if (tag === "c:lineChart" || tag === "c:line3DChart") return { type: "line" };
  if (tag === "c:areaChart" || tag === "c:area3DChart") return { type: "area" };
  if (tag === "c:scatterChart") return { type: "scatter" };
  if (tag === "c:pieChart") return { type: "pie" };
  return { type: "unsupported", unsupported: tag.slice(2) };
}

type Plots = ReturnType<typeof matchBalancedTags>;

/** Keep the compatible plot family; report anything that would otherwise silently drop. */
export function selectSupportedChartPlots(plots: Plots): { supported: Plots; omitted: string[] } {
  if (plots.length < 2) return { supported: plots, omitted: [] };
  const cartesian = plots.filter(
    ({ tag }) => tag === "c:barChart" || tag === "c:bar3DChart" || isOverlayPlot(tag),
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

export function isHorizontalChartCombo(chart: OoxmlChart): boolean {
  return (
    chart.barDir === "bar" &&
    chart.series.some(({ seriesType }) => seriesType === "bar") &&
    chart.series.some(({ seriesType }) => seriesType && seriesType !== "bar")
  );
}

function isHorizontalBarPlot({ tag, body }: Plots[number]): boolean {
  if (tag !== "c:barChart" && tag !== "c:bar3DChart") return false;
  const dir = matchBalancedTags(body, ["c:barDir"])[0];
  return dir ? getXmlAttr(dir.attrs, "val") === "bar" : false;
}

export function isOverlayPlot(tag: string): boolean {
  return (
    tag === "c:lineChart" ||
    tag === "c:line3DChart" ||
    tag === "c:areaChart" ||
    tag === "c:area3DChart" ||
    tag === "c:scatterChart"
  );
}

export function horizontalComboPlots(plots: Plots): boolean {
  return plots.some(({ tag }) => isOverlayPlot(tag)) && plots.some(isHorizontalBarPlot);
}

export function unsupportedChartFeatures(xml: string, plotArea: string, plots: Plots): string[] {
  const features: string[] = [];
  if (plots.some(({ body }) => matchBalancedTags(body, ["c:trendline"]).length > 0))
    features.push("trendline");
  if (plots.some(({ body }) => matchBalancedTags(body, ["c:upDownBars"]).length > 0))
    features.push("up/down bars");
  if (matchBalancedTags(plotArea, ["c:dTable"])[0]) features.push("data table");
  if (plots.some(({ body }) => matchBalancedTags(body, ["c:errBars"]).length > 0))
    features.push("error bars");
  const chartDrawing = matchBalancedTags(xml, [
    "c:userShapes",
    "c:chart",
    "c:plotArea",
    "c:extLst",
  ]).some(({ tag }) => tag === "c:userShapes");
  if (chartDrawing) features.push("user shapes");
  return features;
}

const koreanChartNames = new Map([
  ["barChart", "막대형"],
  ["lineChart", "꺾은선형"],
  ["pieChart", "원형"],
  ["areaChart", "영역형"],
  ["scatterChart", "분산형"],
  ["pie3DChart", "3D 원형"],
  ["doughnutChart", "도넛형"],
  ["bubbleChart", "거품형"],
  ["radarChart", "방사형"],
  ["trendline", "추세선"],
  ["up/down bars", "상승·하락 막대"],
  ["data table", "데이터 표"],
  ["error bars", "오차 막대"],
  ["user shapes", "사용자 도형"],
  ["unknown", "알 수 없는 종류"],
]);

export function chartNoticeName(name: string, locale: VellumLocale): string {
  return locale === "ko" ? (koreanChartNames.get(name) ?? name) : name;
}

function unsupportedNotice(chart: OoxmlChart, locale: VellumLocale): string | undefined {
  const series = chart.omittedPlots ?? [];
  const features = chart.omittedFeatures ?? [];
  if (!series.length && !features.length) return undefined;
  const ko = locale === "ko";
  const labels = ko
    ? ["지원하지 않는 차트 내용", "지원하지 않는 차트 계열", "지원하지 않는 차트 기능"]
    : ["Unsupported chart content", "Unsupported chart series", "Unsupported chart features"];
  const index = series.length && features.length ? 0 : series.length ? 1 : 2;
  return `${labels[index]}: ${[...series, ...features].map((name) => chartNoticeName(name, locale)).join(", ")}`;
}

export function chartNotice(
  chart: OoxmlChart,
  plan?: ChartCartesianPlan,
  locale: VellumLocale = "en",
): string | undefined {
  const unsupported = unsupportedNotice(chart, locale);
  const fallback =
    plan?.stacked &&
    ((chart.valAxis?.logBase && !plan.primaryRange.logBase) ||
      (chart.secondaryValAxis?.logBase && plan.secondaryRange && !plan.secondaryRange.logBase));
  if (!fallback) return unsupported;
  const label =
    locale === "ko"
      ? "이 누적 차트는 로그 축을 사용할 수 없습니다"
      : "Log scale unavailable for this stacked chart";
  return unsupported ? `${unsupported} · ${label}` : label;
}

export function drawUnsupportedChart(
  ctx: CanvasRenderingContext2D,
  label: string,
  plot: PlotRect,
): void {
  ctx.fillStyle = "#64748b";
  ctx.font = "500 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(label, plot.x + plot.w / 2, plot.y + plot.h / 2);
  ctx.textAlign = "left";
}

export function drawChartNotice(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  text: string,
  extraTop: number,
): void {
  if (bounds.height < 16 || bounds.width < 16) return;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#92400e";
  ctx.font = "bold 11px system-ui, sans-serif";
  ctx.fillText(
    text,
    bounds.x + bounds.width / 2,
    bounds.y + Math.min(extraTop + 3, bounds.height - 12),
    bounds.width - 8,
  );
  ctx.restore();
}
