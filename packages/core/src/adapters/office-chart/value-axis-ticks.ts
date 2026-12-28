import type { PlotRect, ValueRange } from "../office-chart-axes.js";
import { estimateTextWidth, formatChartNumber } from "../office-chart-format.js";
import type { OoxmlChartAxis } from "../office-chart-parser.js";
import { axisValueFraction, valueAxisCoordinate } from "./axis-crossing.js";
import { axisMidpoint, logMajorTicks } from "./log-axis.js";

function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  return ([1, 2, 2.5, 5, 10].find((v) => v >= fraction) ?? 10) * power;
}

export function fitLinearAxis(
  range: ValueRange,
  axis: OoxmlChartAxis | undefined,
  automatic: boolean,
  percentStacked = false,
): ValueRange {
  if (!axis || (!axis.majorUnit && !automatic)) return range;
  const { minVal, maxVal } = percentStacked ? percentBounds(range, axis) : range;
  const step = axis.majorUnit ?? niceStep((maxVal - minVal) / 4);
  if (!(step > 0) || !Number.isFinite(step)) return range;
  const keepLow = axis.min !== undefined || percentStacked;
  const low = keepLow ? minVal : Math.floor(minVal / step + 1e-10) * step;
  // Leave room above an automatic positive maximum, even when it is already a tick.
  const roundedHigh = maxVal > 0 ? (Math.floor(maxVal / step + 1e-10) + 1) * step : 0;
  const high = axis.max !== undefined || percentStacked ? maxVal : roundedHigh;
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low)
    return { ...range, majorStep: step };
  return { minVal: low, maxVal: high, majorStep: step };
}

function percentBounds(range: ValueRange, axis: OoxmlChartAxis): ValueRange {
  return {
    minVal: axis.min !== undefined ? range.minVal : range.minVal < 0 ? -100 : 0,
    maxVal: axis.max !== undefined ? range.maxVal : 100,
  };
}

export function valueAxisTicks(range: ValueRange): { values: number[]; step: number } {
  const span = range.maxVal - range.minVal;
  if (range.logBase) return { values: logMajorTicks(range, range.logBase), step: range.minVal };
  let step = range.majorStep;
  if (step === undefined || !Number.isFinite(span / step)) {
    return { values: [range.minVal, axisMidpoint(range), range.maxVal], step: span / 2 };
  }
  // Bound work for malformed or tiny units while preserving a multiple of the requested interval.
  step *= Math.max(1, Math.ceil(span / step / 99));
  const count = Math.min(100, Math.floor(span / step + 1e-9) + 1);
  const values = Array.from({ length: count }, (_, i) => {
    const value = range.minVal + i * step;
    return Math.abs(value) < step * 1e-10 ? 0 : value;
  });
  return { values, step };
}

export function formatValueAxisTick(
  value: number,
  step: number,
  axis: OoxmlChartAxis | undefined,
  percentStacked: boolean,
  fmt: string | undefined,
  date1904?: boolean,
): string {
  const divisor = percentStacked ? 1 : (axis?.displayUnit ?? 1);
  const displayed = value / divisor;
  if (axis?.logBase && (!fmt || fmt.toLowerCase() === "general"))
    return String(Number(displayed.toPrecision(8)));
  return formatChartNumber(displayed, fmt, {
    percentStacked,
    step: (axis?.logBase ? value : step) / divisor,
    date1904,
  });
}

export function drawVerticalValueTicks(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  range: ValueRange,
  ticks: ReturnType<typeof valueAxisTicks>,
  x: number,
  options: {
    axis?: OoxmlChartAxis | undefined;
    percentStacked: boolean;
    fmt?: string | undefined;
    date1904?: boolean | undefined;
    bounds?: { x: number; width: number } | undefined;
  },
): void {
  const bounds = options.bounds;
  const available =
    bounds && (ctx.textAlign === "left" ? bounds.x + bounds.width - x : x - bounds.x);
  const maxWidth =
    available === undefined ? undefined : Math.max(1, available - (options.axis?.title ? 20 : 4));
  let lastY: number | undefined;
  for (let i = ticks.values.length - 1; i >= 0; i--) {
    const value = ticks.values[i];
    if (value === undefined) continue;
    const fraction = axisValueFraction(range, value);
    const y = plot.y + (1 - fraction) * plot.h + fraction * Math.min(6, plot.h);
    if (lastY !== undefined && Math.abs(y - lastY) < 9) continue;
    lastY = y;
    const text = formatValueAxisTick(
      value,
      ticks.step,
      options.axis,
      options.percentStacked,
      options.fmt,
      options.date1904,
    );
    if (maxWidth === undefined) ctx.fillText(text, x, y);
    else ctx.fillText(text, x, y, maxWidth);
  }
}

export function drawHorizontalValueTicks(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  range: ValueRange,
  ticks: ReturnType<typeof valueAxisTicks>,
  baseline: number,
  opts: { axis?: OoxmlChartAxis; percentStacked: boolean; fmt?: string; date1904?: boolean },
): void {
  let right = -Infinity;
  for (const value of ticks.values) {
    const text = formatValueAxisTick(
      value,
      ticks.step,
      opts.axis,
      opts.percentStacked,
      opts.fmt,
      opts.date1904,
    );
    const x = valueAxisCoordinate(plot, range, value, true);
    if (range.logBase) {
      const half = estimateTextWidth(text, 9, ctx) / 2;
      if (x - half < right + 4) continue;
      right = x + half;
    }
    ctx.fillText(text, x, baseline);
  }
}

export function drawValueGrid(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  range: ValueRange,
  axis: OoxmlChartAxis | undefined,
  horizontal: boolean,
  ticks: readonly number[],
  zeroLine = true,
): void {
  if (axis?.deleted) return;
  const line = (value: number) => {
    const c = valueAxisCoordinate(plot, range, value, horizontal);
    if (horizontal) {
      ctx.moveTo(c, plot.y);
      ctx.lineTo(c, plot.y + plot.h);
    } else {
      ctx.moveTo(plot.x, c);
      ctx.lineTo(plot.x + plot.w, c);
    }
  };
  ctx.lineWidth = 1;
  if (axis?.majorGridlines) {
    ctx.strokeStyle = "#e2e8f0";
    ctx.beginPath();
    for (const tick of ticks) line(tick);
    ctx.stroke();
  }
  if (zeroLine && range.minVal < 0 && range.maxVal > 0) {
    ctx.strokeStyle = "#94a3b8";
    ctx.beginPath();
    line(0);
    ctx.stroke();
  }
}
