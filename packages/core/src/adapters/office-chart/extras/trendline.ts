import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { PlotRect } from "../../office-chart-axes.js";
import type { ChartCartesianPlan } from "../../office-chart-geometry.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import type { OoxmlChart } from "../chart-types.js";
import { parseChartLineAppearance } from "../line-appearance.js";
import { seriesGeometry } from "./series-geometry.js";
import { type ExtraColor, readExtraColor } from "./theme-color.js";
import { type TrendModel, trendPoints } from "./trend-fit.js";

export interface ChartTrendline extends TrendModel {
  /** Categories the line reaches past the last and before the first point. */
  forward: number;
  backward: number;
  stroke?: ExtraColor;
  width?: number;
  dash?: readonly number[];
}

const TYPES = new Set(["linear", "exp", "log", "poly", "power", "movingAvg"]);

function value(xml: string, tag: string): string | undefined {
  const block = matchTagBlocks(xml, tag)[0];
  return block ? (getXmlAttr(block.header, "val") ?? undefined) : undefined;
}

function number(xml: string, tag: string, fallback: number): number {
  const parsed = Number.parseFloat(value(xml, tag) ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function parseTrendlines(serXml: string): ChartTrendline[] {
  return matchBalancedTags(serXml, ["c:trendline"]).flatMap(({ body }) => {
    const type = value(body, "c:trendlineType") ?? "linear";
    if (!TYPES.has(type)) return [];
    const shape = matchBalancedTags(body, ["c:spPr"])[0]?.body ?? "";
    const line = matchBalancedTags(shape, ["a:ln"])[0]?.body ?? "";
    const stroke = readExtraColor(line);
    const appearance = parseChartLineAppearance(`<c:spPr>${shape}</c:spPr>`);
    const intercept = Number.parseFloat(value(body, "c:intercept") ?? "");
    return {
      type: type as TrendModel["type"],
      order: number(body, "c:order", 2),
      period: number(body, "c:period", 2),
      forward: Math.max(0, number(body, "c:forward", 0)),
      backward: Math.max(0, number(body, "c:backward", 0)),
      ...(Number.isFinite(intercept) ? { intercept } : {}),
      ...(stroke.color || stroke.themeXml ? { stroke } : {}),
      ...(appearance?.width !== undefined ? { width: appearance.width } : {}),
      ...(appearance?.dash ? { dash: appearance.dash } : {}),
    };
  });
}

function strokeTrend(
  ctx: CanvasRenderingContext2D,
  path: Array<readonly [number, number]>,
  trend: ChartTrendline,
  color: string,
) {
  const width = trend.width ?? 1.5;
  ctx.strokeStyle = trend.stroke?.color ?? color;
  ctx.lineWidth = width;
  if (trend.dash) ctx.setLineDash(trend.dash.map((length) => length * width));
  ctx.beginPath();
  path.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

/** Fits and strokes the saved trendlines over their series, inside the plot (#3389). */
export function drawTrendlines(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  trendlines: Readonly<Record<number, readonly ChartTrendline[]>>,
): void {
  for (const [index, trends] of Object.entries(trendlines)) {
    const geometry = seriesGeometry(chart, plan, plot, Number(index));
    if (!geometry) continue;
    const points = geometry.values
      .flatMap((v, i) => {
        const x = geometry.xs[i] ?? Number.NaN;
        return Number.isFinite(v) && Number.isFinite(x) ? [[x, v] as const] : [];
      })
      .sort((a, b) => a[0] - b[0]);
    const first = points[0]?.[0] ?? 1;
    const last = points.at(-1)?.[0] ?? 1;
    for (const trend of trends) {
      const path = trendPoints(trend, points, first - trend.backward, last + trend.forward).map(
        ([x, y]) => {
          const along = geometry.along(x);
          const across = geometry.value(y);
          return geometry.horizontal ? ([across, along] as const) : ([along, across] as const);
        },
      );
      if (path.length < 2) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(plot.x, plot.y, plot.w, plot.h);
      ctx.clip();
      strokeTrend(ctx, path, trend, geometry.color);
      ctx.restore();
    }
  }
}
