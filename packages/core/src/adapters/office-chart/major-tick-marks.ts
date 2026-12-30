import type { PlotRect, ValueRange } from "../office-chart-axes.js";
import { getXmlAttr } from "../office-xml-attributes.js";
import type { BalancedTagMatch } from "../office-xml-balance.js";
import { readOfficeDirectChildren } from "../office-xml-children.js";
import { officeNamespacePrefix } from "../office-xml-namespaces.js";
import { categoryPointX, valueAxisCoordinate } from "./axis-crossing.js";
import type { OoxmlChartAxis } from "./chart-types.js";
import { dateCategoryFraction } from "./date-categories.js";

export type ChartMajorTickMark = "cross" | "out" | "in" | "none";

function isChartMajorTickMark(child: BalancedTagMatch, axisAttrs: string): boolean {
  const colon = child.tag.indexOf(":");
  if (child.tag.slice(colon + 1) !== "majorTickMark") return false;
  const prefix = colon < 0 ? "" : child.tag.slice(0, colon);
  const declaration = prefix ? `xmlns:${prefix}` : "xmlns";
  const uri = getXmlAttr(child.attrs, declaration) ?? getXmlAttr(axisAttrs, declaration);
  // Office parts use a canonical c: prefix after normalization. A local declaration wins.
  return uri === null ? prefix === "c" : officeNamespacePrefix(uri) === "c";
}

export function parseMajorTickMark(
  xml: string,
  axisAttrs = "",
): Pick<OoxmlChartAxis, "majorTickMark"> {
  const mark = readOfficeDirectChildren(xml).find((child) =>
    isChartMajorTickMark(child, axisAttrs),
  );
  const val = mark && getXmlAttr(mark.attrs, "val");
  return val === "cross" || val === "out" || val === "in" || val === "none"
    ? { majorTickMark: val }
    : {};
}

interface TickEdge {
  stationary: number;
  parallel: boolean;
  outward: 1 | -1;
}

function drawMajorTicks(
  ctx: CanvasRenderingContext2D,
  axis: OoxmlChartAxis | undefined,
  positions: Iterable<number>,
  edge: TickEdge,
): void {
  const mark = axis?.majorTickMark;
  if (axis?.deleted || !mark || mark === "none") return;
  const from = edge.stationary - (mark === "out" ? 0 : 3 * edge.outward);
  const to = edge.stationary + (mark === "in" ? 0 : 3 * edge.outward);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const position of positions) {
    if (edge.parallel) {
      ctx.moveTo(position, from);
      ctx.lineTo(position, to);
    } else {
      ctx.moveTo(from, position);
      ctx.lineTo(to, position);
    }
  }
  ctx.stroke();
}

export function markChartValueTicks(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  range: ValueRange,
  values: readonly number[],
  axis: OoxmlChartAxis | undefined,
  edge: TickEdge,
): void {
  if (!axis?.majorTickMark || axis.majorTickMark === "none") return;
  drawMajorTicks(
    ctx,
    axis,
    values.map((value) => valueAxisCoordinate(plot, range, value, edge.parallel)),
    edge,
  );
}

export function markChartCategoryTicks(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  count: number,
  axis: OoxmlChartAxis | undefined,
  edge: TickEdge,
  midCategory?: boolean,
  reversed?: boolean,
): void {
  if (!axis?.majorTickMark || axis.majorTickMark === "none") return;
  const step = Math.max(1, Math.ceil((count * 3) / Math.max(1, edge.parallel ? plot.w : plot.h)));
  const positions = Array.from({ length: Math.ceil(count / step) }, (_, i) => {
    const index = i * step;
    if (edge.parallel) return categoryPointX(plot, index, count, midCategory, reversed);
    return (
      plot.y +
      (dateCategoryFraction(plot.dateScale, index, !reversed) ??
        ((reversed ? index : count - 1 - index) + 0.5) / count) *
        plot.h
    );
  });
  drawMajorTicks(ctx, axis, positions, edge);
}
