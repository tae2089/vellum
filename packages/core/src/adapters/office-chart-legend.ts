import {
  estimateTextWidth,
  formatChartCategory,
  truncateWithEllipsis,
} from "./office-chart-format.js";
import type { OoxmlChart, OoxmlChartSeries } from "./office-chart-parser.js";

export const CHART_PALETTE = [
  "#2563eb",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#06b6d4",
] as const;

export interface ChartLegendItem {
  label: string;
  color: string;
  noFill?: true;
}

/** Resolves the fill or stroke color for a cartesian series, honoring explicit `<c:spPr>` colors. */
export function resolveSeriesColor(series: OoxmlChartSeries | undefined, index: number): string {
  return series?.color ?? CHART_PALETTE[index % CHART_PALETTE.length] ?? "#2563eb";
}

/** Resolves the fill color for a pie slice or bar point, honoring explicit `<c:dPt>` colors. */
export function resolvePointColor(series: OoxmlChartSeries | undefined, index: number): string {
  return series?.pointColors?.[index] ?? CHART_PALETTE[index % CHART_PALETTE.length] ?? "#2563eb";
}

/**
 * Resolves legend items for a chart.
 * Pie charts list each category with its corresponding slice color (#1600);
 * cartesian charts list each series with its series color (#1601).
 */
export function resolveLegendItems(chart: OoxmlChart): ChartLegendItem[] {
  if (chart.type === "unsupported" || chart.showLegend === false) return [];
  const hidden = new Set(chart.deletedLegendEntries);
  if (chart.type === "pie") {
    const first = chart.series[0];
    if (!first) return [];
    const count = Math.max(first.values.length, first.categories.length);
    const catFmt = chart.catAxis?.numFmt ?? first.categoryFormatCode;
    const items: ChartLegendItem[] = [];
    for (let i = 0; i < count; i++) {
      if (hidden.has(i)) continue;
      const raw = first.categories[i];
      const label = raw ? formatChartCategory(raw, catFmt, chart.date1904) : `Item ${i + 1}`;
      items.push({ label, color: resolvePointColor(first, i) });
    }
    return items;
  }
  return chart.series.flatMap((s, i) =>
    hidden.has(s.index ?? i)
      ? []
      : [
          {
            label: s.name || `Series ${i + 1}`,
            color: resolveSeriesColor(s, i),
            ...(s.noFill ? { noFill: true as const } : {}),
          },
        ],
  );
}

/** Returns true when a chart should render a legend block. */
export function shouldShowLegend(chart: OoxmlChart, items: readonly ChartLegendItem[]): boolean {
  return chart.type !== "unsupported" && chart.showLegend !== false && items.length > 0;
}

/**
 * Draws a horizontal legend strip with each swatch vertically aligned to its label center (#1602).
 * Uses CJK-aware width measurement and ellipsis truncation so items never collide or clip.
 */
export function drawChartLegend(
  ctx: CanvasRenderingContext2D,
  items: readonly ChartLegendItem[],
  x: number,
  centerY: number,
  maxWidth: number,
): void {
  if (items.length === 0) return;
  const fontSize = 9;
  const swatchSize = 7;
  const swatchGap = 4;
  const itemGap = 10;
  ctx.save();
  ctx.font = `400 ${fontSize}px system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const widths = items.map(
    (it) => swatchSize + swatchGap + Math.min(96, estimateTextWidth(it.label, fontSize, ctx)),
  );
  const totalWidth =
    widths.reduce((sum, w) => sum + w, 0) + itemGap * Math.max(0, items.length - 1);
  let cx = totalWidth < maxWidth ? x + (maxWidth - totalWidth) / 2 : x;
  const rightLimit = x + maxWidth;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    const remaining = rightLimit - cx - swatchSize - swatchGap;
    if (remaining < 14) break;
    const label = truncateWithEllipsis(item.label, Math.min(96, remaining), fontSize, ctx);
    if (!item.noFill) {
      ctx.fillStyle = item.color;
      ctx.fillRect(cx, centerY - swatchSize / 2, swatchSize, swatchSize);
    }
    ctx.fillStyle = "#334155";
    ctx.fillText(label, cx + swatchSize + swatchGap, centerY);
    cx += swatchSize + swatchGap + estimateTextWidth(label, fontSize, ctx) + itemGap;
  }
  ctx.restore();
}
