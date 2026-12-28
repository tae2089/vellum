import type { PlotRect } from "../office-chart-axes.js";
import type { ChartBounds } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";

export interface ManualChartLayout {
  target?: "inner" | "outer";
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  widthAsEdge?: boolean;
  heightAsEdge?: boolean;
}

export function parseManualChartLayout(container: string): ManualChartLayout | undefined {
  const scope =
    matchBalancedTags(container, ["c:layout", "c:legendEntry", "c:extLst"]).find(
      ({ tag }) => tag === "c:layout",
    )?.body ?? "";
  const xml = matchBalancedTags(scope, ["c:manualLayout"])[0]?.body;
  if (!xml) return undefined;
  const nodes = matchBalancedTags(xml, [
    "c:x",
    "c:y",
    "c:w",
    "c:h",
    "c:wMode",
    "c:hMode",
    "c:layoutTarget",
    "c:extLst",
  ]);
  const val = (tag: string) =>
    /\bval\s*=\s*["']([^"']+)["']/.exec(nodes.find((part) => part.tag === tag)?.attrs ?? "")?.[1];
  const parsed: ManualChartLayout = {};
  for (const field of ["x", "y", "w", "h"] as const) {
    const value = Number(val(`c:${field}`));
    if (Number.isFinite(value)) parsed[field] = value;
  }
  if (Object.keys(parsed).length === 0) return undefined;
  const target = val("c:layoutTarget");
  if (target === "outer" || target === "inner") parsed.target = target;
  if (val("c:wMode") === "edge") parsed.widthAsEdge = true;
  if (val("c:hMode") === "edge") parsed.heightAsEdge = true;
  return parsed;
}

export function manualPlotWidth(
  layout: ManualChartLayout,
  bounds: ChartBounds,
  fallback: PlotRect,
  insets?: { padLeft: number; padRight: number },
): { x: number; w: number } {
  const [x, w] = resolveDimension(
    bounds.x,
    bounds.width,
    fallback.x,
    fallback.w,
    layout.x,
    layout.w,
    layout.widthAsEdge,
  );
  return layout.target === "outer" && insets
    ? { x, w: Math.max(1, w - insets.padLeft - insets.padRight) }
    : { x, w };
}

function resolveDimension(
  origin: number,
  total: number,
  fallbackStart: number,
  fallbackSize: number,
  position?: number,
  size?: number,
  edge?: boolean,
): [number, number] {
  const start = position === undefined ? fallbackStart - origin : position * total;
  const offset = Math.min(Math.max(0, start), Math.max(0, total - 1));
  const length = size === undefined ? fallbackSize : size * total - (edge ? offset : 0);
  return [origin + offset, Math.min(total - offset, Math.max(1, length))];
}

export function applyManualChartRect(
  layout: ManualChartLayout | undefined,
  bounds: ChartBounds,
  fallback: PlotRect,
): PlotRect {
  if (!layout) return fallback;
  const { x, w } = manualPlotWidth(layout, bounds, fallback);
  const [y, h] = resolveDimension(
    bounds.y,
    bounds.height,
    fallback.y,
    fallback.h,
    layout.y,
    layout.h,
    layout.heightAsEdge,
  );
  return { x, y, w, h };
}

function fitInsets(total: number, start: number, end: number): [number, number] {
  const factor = Math.min(1, Math.max(0, total - 1) / Math.max(1, start + end));
  return [start * factor, end * factor];
}

export function insetOuterChartPlot(
  outer: PlotRect,
  pad: { top: number; right: number; bottom: number; left: number },
): PlotRect {
  const [left, right] = fitInsets(outer.w, pad.left, pad.right);
  const [top, bottom] = fitInsets(outer.h, pad.top, pad.bottom);
  return {
    x: outer.x + left,
    y: outer.y + top,
    w: outer.w - left - right,
    h: outer.h - top - bottom,
    layoutBounds: { x: outer.x, y: outer.y, width: outer.w, height: outer.h },
  };
}
