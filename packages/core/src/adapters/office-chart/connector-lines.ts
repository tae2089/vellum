import type { PlotRect } from "../office-chart-axes.js";
import { extractSolidFillHex } from "../office-chart-format.js";
import type { ChartBarRect, ChartLinePoint, IndexedChartSeries } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";

export interface ChartConnector {
  width: number;
  color: string;
}

export function parseChartConnector(
  xml: string,
  tag: "c:dropLines" | "c:serLines",
): ChartConnector | undefined {
  const connector = matchBalancedTags(xml, [tag, "c:ser", "c:extLst"]).find(
    (node) => node.tag === tag,
  );
  if (!connector) return undefined;
  const body = connector.body;
  if (/<a:noFill(?:\s|\/?>)/.test(body)) return undefined;
  const width = Number(/<a:ln\b[^>]*\bw\s*=\s*["'](\d+)["']/.exec(body)?.[1]);
  if (width === 0) return undefined;
  return {
    color: extractSolidFillHex(body) ?? "#64748b",
    width: Number.isFinite(width) ? Math.min(1584000, width) / 12700 : 1,
  };
}

export function drawChartDropLines(
  ctx: CanvasRenderingContext2D,
  points: readonly ChartLinePoint[],
  axisY: number,
  plot: PlotRect,
  paint: ChartConnector,
): void {
  ctx.save();
  ctx.strokeStyle = paint.color;
  ctx.lineWidth = paint.width;
  ctx.beginPath();
  for (const { x, y } of points) {
    if (y < plot.y || y > plot.y + plot.h) continue;
    ctx.moveTo(x, y);
    ctx.lineTo(x, axisY);
  }
  ctx.stroke();
  ctx.restore();
}

function connectBars(
  ctx: CanvasRenderingContext2D,
  a: ChartBarRect,
  b: ChartBarRect,
  horizontal: boolean,
  paint: ChartConnector,
): void {
  const [first, last] = a.primaryCoord <= b.primaryCoord ? [a, b] : [b, a];
  const nearer = first.primaryCoord + first.barThickness;
  const far = last.primaryCoord;
  const positiveAtStart = !horizontal;
  const v1 = first.isPos === positiveAtStart ? first.barStart : first.barEnd;
  const v2 = last.isPos === positiveAtStart ? last.barStart : last.barEnd;
  ctx.strokeStyle = paint.color;
  ctx.lineWidth = paint.width;
  ctx.beginPath();
  ctx.moveTo(horizontal ? v1 : nearer, horizontal ? nearer : v1);
  ctx.lineTo(horizontal ? v2 : far, horizontal ? far : v2);
  ctx.stroke();
}

export function drawChartStackedConnectors(
  ctx: CanvasRenderingContext2D,
  bars: readonly ChartBarRect[],
  series: readonly IndexedChartSeries[],
  horizontal: boolean,
): void {
  if (!series.some(({ series: item }) => item.connector)) return;
  const previous = new Map<number, ChartBarRect>();
  ctx.save();
  for (const bar of bars) {
    const paint = series[bar.seriesIndex]?.series.connector;
    if (!paint) continue;
    const prior = previous.get(bar.seriesIndex);
    if (prior?.categoryIndex === bar.categoryIndex - 1)
      connectBars(ctx, prior, bar, horizontal, paint);
    previous.set(bar.seriesIndex, bar);
  }
  ctx.restore();
}
