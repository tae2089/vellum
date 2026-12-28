import type { ChartBounds } from "../office-chart-geometry.js";
import {
  type ChartLegendItem,
  LEGEND_ROW_HEIGHT,
  type LegendLayout,
  measureLegendColumn,
  planChartLegend,
} from "../office-chart-legend.js";
import type { OoxmlChart } from "../office-chart-parser.js";
import { applyManualChartRect, type ManualChartLayout } from "./manual-layout.js";

type SidePadding = { padLeft: number; padRight: number };

export interface LegendPlacement {
  layout: LegendLayout;
  x: number;
  w: number;
  lastRowY: number;
  extraTop?: number;
  extraBottom?: number;
}

export function legendColumnWidth(
  ctx: CanvasRenderingContext2D,
  items: readonly ChartLegendItem[],
  bounds: ChartBounds,
  position?: string,
): number {
  if (position !== "l" && position !== "r" && position !== "tr") return 0;
  return measureLegendColumn(ctx, items, Math.max(20, bounds.width * 0.32));
}

export function reserveLegendColumn(
  side: SidePadding,
  width: number,
  position: string | undefined,
): SidePadding {
  if (!width) return side;
  return position === "l"
    ? { ...side, padLeft: side.padLeft + width + 8 }
    : { ...side, padRight: side.padRight + width + 8 };
}

function planManualLegend(
  ctx: CanvasRenderingContext2D,
  items: readonly ChartLegendItem[],
  bounds: ChartBounds,
  manual: ManualChartLayout,
): LegendPlacement {
  const available = Math.max(20, bounds.width - 12);
  const natural = planChartLegend(ctx, items, available);
  const naturalWidth = Math.min(available, Math.max(20, ...natural.rows.map(({ width }) => width)));
  const rect = applyManualChartRect(manual, bounds, {
    x: bounds.x + 6,
    y: bounds.y + bounds.height - LEGEND_ROW_HEIGHT - 3,
    w: naturalWidth,
    h: LEGEND_ROW_HEIGHT + natural.extraBottom,
  });
  const layout = planChartLegend(
    ctx,
    items,
    rect.w,
    Math.max(1, Math.floor(rect.h / LEGEND_ROW_HEIGHT)),
  );
  return {
    layout,
    x: rect.x,
    w: rect.w,
    lastRowY: rect.y + layout.extraBottom + LEGEND_ROW_HEIGHT / 2,
  };
}

export function planLegendPlacement(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  bounds: ChartBounds,
  items: readonly ChartLegendItem[],
  side: SidePadding,
  column: number,
  titleExtra = 0,
): LegendPlacement {
  if (chart.legendLayout) return planManualLegend(ctx, items, bounds, chart.legendLayout);
  const position = chart.legendPos;
  const titleInset = chart.title ? 24 + titleExtra : 6;
  const top = bounds.y + titleInset;
  if (column > 0) {
    const available = Math.max(LEGEND_ROW_HEIGHT, bounds.height - titleInset - 6);
    const layout = planChartLegend(
      ctx,
      items,
      column,
      Math.floor(available / LEGEND_ROW_HEIGHT),
      1,
    );
    const x = position === "l" ? bounds.x + 6 : bounds.x + bounds.width - 6 - column;
    const lastRowY =
      position === "tr"
        ? top + LEGEND_ROW_HEIGHT / 2 + layout.extraBottom
        : top + (available + layout.extraBottom) / 2;
    return { layout, x, w: column, lastRowY };
  }
  const inset = chart.type === "pie" ? 12 : side.padLeft;
  const right = chart.type === "pie" ? 12 : side.padRight;
  const x = bounds.x + inset;
  const w = Math.max(20, bounds.width - inset - right);
  const layout = planChartLegend(
    ctx,
    items,
    w,
    Math.max(1, Math.floor((bounds.height * 0.42) / LEGEND_ROW_HEIGHT)),
  );
  if (position === "t") {
    return {
      layout,
      x,
      w,
      lastRowY: top + LEGEND_ROW_HEIGHT / 2 + layout.extraBottom,
      extraTop: LEGEND_ROW_HEIGHT + layout.extraBottom + 3,
    };
  }
  return { layout, x, w, lastRowY: bounds.y + bounds.height - 10, extraBottom: layout.extraBottom };
}
