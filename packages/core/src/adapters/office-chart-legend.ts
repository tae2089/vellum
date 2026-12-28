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
  return (
    series?.color ?? series?.styleColor ?? CHART_PALETTE[index % CHART_PALETTE.length] ?? "#2563eb"
  );
}

/** Resolves the fill color for a pie slice or bar point, honoring explicit `<c:dPt>` colors. */
export function resolvePointColor(series: OoxmlChartSeries | undefined, index: number): string {
  const palette = series?.pointPalette;
  return (
    series?.pointColors?.[index] ??
    palette?.[index % palette.length] ??
    CHART_PALETTE[index % CHART_PALETTE.length] ??
    "#2563eb"
  );
}

function pointLegendItems(
  chart: OoxmlChart,
  first: OoxmlChartSeries,
  hidden: ReadonlySet<number>,
): ChartLegendItem[] {
  const count = Math.max(first.values.length, first.categories.length);
  const catFmt = chart.catAxis?.numFmt ?? first.categoryFormatCode;
  const items: ChartLegendItem[] = [];
  for (let i = 0; i < count; i++) {
    if (hidden.has(i)) continue;
    const raw = first.categories[i];
    const fallback = chart.type === "pie" ? `Item ${i + 1}` : String(i + 1);
    const label = raw ? formatChartCategory(raw, catFmt, chart.date1904) : fallback;
    items.push({ label, color: resolvePointColor(first, i) });
  }
  return items;
}

/**
 * Resolves legend items for a chart.
 * Pie charts list each category with its corresponding slice color (#1600);
 * cartesian charts list each series with its series color (#1601).
 */
export function resolveLegendItems(chart: OoxmlChart): ChartLegendItem[] {
  if (chart.type === "unsupported" || chart.showLegend === false) return [];
  const hidden = new Set(chart.deletedLegendEntries);
  const first = chart.series[0];
  if (
    chart.type === "pie" ||
    (chart.type === "bar" && chart.series.length === 1 && first?.varyColors)
  ) {
    if (!first) return [];
    return pointLegendItems(chart, first, hidden);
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

const LEGEND_FONT = 9;
const SWATCH = 7;
const SWATCH_GAP = 4;
const ITEM_GAP = 10;
export const LEGEND_ROW_HEIGHT = 13;

interface LegendRun extends ChartLegendItem {
  width: number;
}

interface LegendRow {
  items: LegendRun[];
  width: number;
}

export interface LegendLayout {
  rows: LegendRow[];
  extraBottom: number;
}

function legendRun(ctx: CanvasRenderingContext2D, item: ChartLegendItem, width: number): LegendRun {
  const textMax = Math.max(0, Math.min(96, width - SWATCH - SWATCH_GAP));
  const label = truncateWithEllipsis(item.label, textMax, LEGEND_FONT, ctx);
  return {
    ...item,
    label,
    width: SWATCH + SWATCH_GAP + estimateTextWidth(label, LEGEND_FONT, ctx),
  };
}

export function measureLegendColumn(
  ctx: CanvasRenderingContext2D,
  items: readonly ChartLegendItem[],
  maxWidth: number,
): number {
  ctx.save();
  ctx.font = `400 ${LEGEND_FONT}px system-ui, sans-serif`;
  const width = Math.max(20, ...items.map((item) => legendRun(ctx, item, maxWidth).width));
  ctx.restore();
  return Math.min(maxWidth, width);
}

/** Packs whole legend items left-to-right and wraps rather than truncating the list. */
export function planChartLegend(
  ctx: CanvasRenderingContext2D,
  items: readonly ChartLegendItem[],
  width: number,
  maxRows = Infinity,
  perRow = Infinity,
): LegendLayout {
  const rows: LegendRow[] = [];
  ctx.save();
  ctx.font = `400 ${LEGEND_FONT}px system-ui, sans-serif`;
  let row: LegendRow = { items: [], width: 0 };
  for (const item of items) {
    const run = legendRun(ctx, item, width);
    if (
      row.items.length &&
      (row.items.length === perRow || row.width + ITEM_GAP + run.width > width)
    ) {
      rows.push(row);
      row = { items: [], width: 0 };
    }
    row.width += run.width + (row.items.length ? ITEM_GAP : 0);
    row.items.push(run);
  }
  if (row.items.length) rows.push(row);
  if (rows.length > maxRows) {
    const omitted = rows.splice(Math.max(0, maxRows - 1)).reduce((n, r) => n + r.items.length, 0);
    const summary = legendRun(ctx, { label: `+${omitted}`, color: "#ffffff", noFill: true }, width);
    rows.push({ items: [summary], width: summary.width });
  }
  ctx.restore();
  return { rows, extraBottom: Math.max(0, rows.length - 1) * LEGEND_ROW_HEIGHT };
}

/** Draws planned legend rows, keeping the existing bottom row anchor and swatch alignment. */
export function drawChartLegend(
  ctx: CanvasRenderingContext2D,
  items: readonly ChartLegendItem[],
  x: number,
  centerY: number,
  maxWidth: number,
  layout = planChartLegend(ctx, items, maxWidth),
  textColor = "#334155",
): void {
  if (items.length === 0) return;
  ctx.save();
  ctx.font = `400 ${LEGEND_FONT}px system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  let rowY = centerY - layout.extraBottom;

  for (const row of layout.rows) {
    let cx = x + Math.max(0, (maxWidth - row.width) / 2);
    for (const item of row.items) {
      if (!item.noFill) {
        ctx.fillStyle = item.color;
        ctx.fillRect(cx, rowY - SWATCH / 2, SWATCH, SWATCH);
      }
      ctx.fillStyle = textColor;
      ctx.fillText(item.label, cx + SWATCH + SWATCH_GAP, rowY);
      cx += item.width + ITEM_GAP;
    }
    rowY += LEGEND_ROW_HEIGHT;
  }
  ctx.restore();
}
