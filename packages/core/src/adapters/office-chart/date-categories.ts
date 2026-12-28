import type { OoxmlChart } from "./chart-types.js";

export interface DateCategoryScale {
  days: number[];
  start: number;
  span: number;
  halfDay: number;
}

/** Positions cached Excel dates by elapsed days, reserving a day-wide slot for each column. */
export function resolveDateCategoryScale(chart: OoxmlChart): DateCategoryScale | undefined {
  if (!chart.catAxis?.dateAxis || chart.type === "pie" || chart.type === "unsupported")
    return undefined;
  const raw = chart.series.find((series) => series.categories.some(Boolean))?.categories;
  if (!raw?.length) return undefined;
  const days = raw.map((value) => (value.trim() ? Number(value) : NaN));
  if (!days.every((value) => Number.isFinite(value))) return undefined;
  const min = Math.min(...days);
  const max = Math.max(...days);
  const padding =
    chart.type === "line" && chart.valAxis?.crossBetween === "midCat" && max > min ? 0 : 0.5;
  const span = max - min + 2 * padding;
  return { days, start: min - padding, span, halfDay: 0.5 / span };
}

export function dateCategoryFraction(
  scale: DateCategoryScale | undefined,
  index: number,
  reversed = false,
): number | undefined {
  if (!scale) return undefined;
  const day = scale.days[index];
  if (day === undefined) return undefined;
  const fraction = (day - scale.start) / scale.span;
  return reversed ? 1 - fraction : fraction;
}
