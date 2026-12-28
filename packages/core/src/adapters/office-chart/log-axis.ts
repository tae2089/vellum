import type { ValueRange } from "../office-chart-axes.js";
import type { OoxmlChartAxis, OoxmlChartSeries } from "../office-chart-parser.js";

function positiveBounds(series: readonly OoxmlChartSeries[]): { dataMin: number; dataMax: number } {
  let dataMin = Infinity;
  let dataMax = 0;
  for (const { values } of series) {
    for (const value of values) {
      if (value <= 0 || !Number.isFinite(value)) continue;
      dataMin = Math.min(dataMin, value);
      dataMax = Math.max(dataMax, value);
    }
  }
  return { dataMin, dataMax };
}

export function resolveLogRange(
  series: readonly OoxmlChartSeries[],
  axis: OoxmlChartAxis | undefined,
): ValueRange | undefined {
  if (!axis?.logBase) return undefined;
  const base = axis.logBase;
  const { dataMin, dataMax } = positiveBounds(series);
  const autoMin = dataMax > 0 ? snapToPower(dataMin, base, Math.floor) : 1;
  const autoMax = dataMax > 0 ? snapToPower(dataMax, base, Math.ceil) : base;
  let minVal = axis.min && axis.min > 0 ? axis.min : autoMin;
  let maxVal = axis.max && axis.max > 0 ? axis.max : autoMax;
  if (maxVal <= minVal) {
    if (axis.max && axis.max > 0 && maxVal / base > 0) minVal = maxVal / base;
    else if (Number.isFinite(minVal * base)) maxVal = minVal * base;
    else minVal /= base;
  }
  return { minVal, maxVal, logBase: base };
}

function summarizePositiveStacks(
  series: readonly OoxmlChartSeries[],
): { totals: number[]; smallest: number } | undefined {
  const totals: number[] = [];
  let smallest = Infinity;
  for (const item of series) {
    for (const [i, value] of item.values.entries()) {
      if (!Number.isFinite(value) || value === 0) continue;
      if (value < 0) return undefined;
      const total = (totals[i] ?? 0) + value;
      if (!Number.isFinite(total)) return undefined;
      totals[i] = total;
      smallest = Math.min(smallest, value);
    }
  }
  return Number.isFinite(smallest) ? { totals, smallest } : undefined;
}

export function resolvePositiveStackedBarLog(
  series: readonly OoxmlChartSeries[],
  chartType: OoxmlChartSeries["seriesType"],
  axis?: OoxmlChartAxis,
): ValueRange | undefined {
  if (!axis?.logBase || series.some((item) => (item.seriesType ?? chartType) !== "bar"))
    return undefined;
  const group = summarizePositiveStacks(series);
  if (!group) return undefined;
  const { totals, smallest } = group;
  const automaticMin = snapToPower(smallest, axis.logBase, Math.floor);
  const lower =
    automaticMin >= smallest ? automaticMin / axis.logBase || automaticMin : automaticMin;
  return resolveLogRange([{ name: "", categories: [], values: [lower, ...totals] }], {
    ...axis,
    min: axis.min ?? lower,
  });
}

function snapToPower(value: number, base: number, round: (value: number) => number): number {
  const exponent = Math.log(value) / Math.log(base);
  const nearest = Math.round(exponent);
  const power = base ** (Math.abs(exponent - nearest) < 1e-10 ? nearest : round(exponent));
  return Number.isFinite(power) && power > 0 ? power : value;
}

export function logMajorTicks(range: ValueRange, base: number): number[] {
  const log = Math.log(base);
  const first = Math.ceil(Math.log(range.minVal) / log - 1e-10);
  const last = Math.floor(Math.log(range.maxVal) / log + 1e-10);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last)
    return [range.minVal, range.maxVal];
  const stride = Math.max(1, Math.ceil((last - first + 1) / 64));
  const values: number[] = [];
  for (let exponent = Math.ceil(first / stride) * stride; exponent <= last; exponent += stride) {
    const value = base ** exponent;
    if (Number.isFinite(value) && value > 0)
      values.push(Math.max(range.minVal, Math.min(range.maxVal, value)));
  }
  return values.length ? values : [range.minVal, range.maxVal];
}

export function axisMidpoint(range: ValueRange): number {
  if (range.logBase) return Math.sqrt(range.minVal) * Math.sqrt(range.maxVal);
  return (range.maxVal + range.minVal) / 2;
}
