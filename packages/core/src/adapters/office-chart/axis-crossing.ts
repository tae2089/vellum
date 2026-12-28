import type { PlotRect, ValueRange } from "../office-chart-axes.js";
import type { OoxmlChartAxis } from "../office-chart-parser.js";

/** Value where the category axis intersects the value scale, if explicitly set. */
export function resolveValueCrossing(range: ValueRange, axis?: OoxmlChartAxis): number | undefined {
  if (axis?.crossesAt !== undefined) {
    return Math.max(range.minVal, Math.min(range.maxVal, axis.crossesAt));
  }
  if (axis?.crosses === "min") return range.minVal;
  if (axis?.crosses === "max") return range.maxVal;
  if (axis?.crosses === "autoZero") return Math.max(range.minVal, Math.min(range.maxVal, 0));
  return undefined;
}

/** Top-down screen position along a value scale. */
export function valueAxisCoordinate(
  plot: PlotRect,
  range: ValueRange,
  value: number,
  horizontal: boolean,
): number {
  const ratio = (value - range.minVal) / (range.maxVal - range.minVal);
  return horizontal ? plot.x + ratio * plot.w : plot.y + (1 - ratio) * plot.h;
}

/** X coordinate of a category point or slot center on the shared category scale. */
export function categoryPointX(
  plot: Pick<PlotRect, "x" | "w">,
  index: number,
  count: number,
  midCategory = false,
): number {
  const ratio = midCategory && count > 1 ? index / (count - 1) : (index + 0.5) / Math.max(1, count);
  return plot.x + ratio * plot.w;
}

/** Maps a category index onto the top-down slot order for a horizontal bar chart. */
export function horizontalCategorySlot(
  index: number,
  count: number,
  orientation?: OoxmlChartAxis["orientation"],
): number {
  return orientation === "maxMin" ? index : count - index - 1;
}

/** Fraction of the category scale on which the value axis sits. */
export function resolveCategoryCrossing(count: number, axis?: OoxmlChartAxis): number | undefined {
  if (axis?.crossesAt !== undefined && count > 0) {
    // Between-category scales have one cell per category; a midCat scale spans the points.
    const span = axis.crossBetween === "midCat" ? Math.max(1, count - 1) : count;
    return Math.max(0, Math.min(1, (axis.crossesAt - 1) / span));
  }
  if (axis?.crosses === "max") return 1;
  if (axis?.crosses === "min" || axis?.crosses === "autoZero") return 0;
  return undefined;
}
