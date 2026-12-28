import type { PlotRect, ValueRange } from "../office-chart-axes.js";
import type { OoxmlChartAxis } from "../office-chart-parser.js";
import { dateCategoryFraction } from "./date-categories.js";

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
  const ratio = axisValueFraction(range, value);
  return horizontal ? plot.x + ratio * plot.w : plot.y + (1 - ratio) * plot.h;
}

export function axisValueFraction(range: ValueRange, value: number): number {
  if (range.logBase) {
    const low = Math.log(range.minVal);
    return (Math.log(value) - low) / (Math.log(range.maxVal) - low);
  }
  return (value - range.minVal) / (range.maxVal - range.minVal);
}

/** X coordinate of a category point or slot center on the shared category scale. */
export function categoryPointX(
  plot: Pick<PlotRect, "x" | "w" | "dateScale">,
  index: number,
  count: number,
  midCategory = false,
  reversed = false,
): number {
  const slot = reversed ? count - index - 1 : index;
  const ratio = midCategory && count > 1 ? slot / (count - 1) : (slot + 0.5) / Math.max(1, count);
  return plot.x + (dateCategoryFraction(plot.dateScale, index, reversed) ?? ratio) * plot.w;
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
