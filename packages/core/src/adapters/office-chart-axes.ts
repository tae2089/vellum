import type { OoxmlChart, OoxmlChartSeries } from "./office-chart-parser.js";

export interface ValueRange {
  minVal: number;
  maxVal: number;
}

export interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function isStackedGrouping(grouping: string | undefined): boolean {
  return grouping === "stacked" || grouping === "percentStacked";
}

export function isHorizontalBar(chart: OoxmlChart): boolean {
  return chart.type === "bar" && chart.barDir === "bar";
}

export function formatAxisTick(val: number, percentStacked = false): string {
  if (percentStacked) return `${Number(val.toFixed(1))}%`;
  const abs = Math.abs(val);
  if (abs > 0 && abs < 1) return String(Number(val.toFixed(2)));
  return String(Number(val.toFixed(1)));
}

export function chartValueRange(series: readonly OoxmlChartSeries[]): ValueRange {
  const nums = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const minVal = Math.min(0, ...nums);
  const maxVal = Math.max(0, ...nums);
  if (maxVal === minVal) return { minVal: 0, maxVal: 1 };
  return { minVal, maxVal };
}

export function categoryAbsSum(series: readonly OoxmlChartSeries[], idx: number): number {
  let sum = 0;
  for (const s of series) {
    const v = s.values[idx];
    if (v !== undefined && Number.isFinite(v)) sum += Math.abs(v);
  }
  return sum;
}

function categorySignedTotals(
  series: readonly OoxmlChartSeries[],
  idx: number,
  percentStacked: boolean,
): { pos: number; neg: number; hasNegative: boolean } {
  let pos = 0;
  let neg = 0;
  let absSum = 0;
  let hasNegative = false;
  for (const s of series) {
    const v = s.values[idx];
    if (v === undefined || !Number.isFinite(v)) continue;
    absSum += Math.abs(v);
    if (v >= 0) pos += v;
    else {
      neg += v;
      hasNegative = true;
    }
  }
  if (percentStacked) {
    pos = absSum > 0 ? (pos / absSum) * 100 : 0;
    neg = absSum > 0 ? (neg / absSum) * 100 : 0;
  }
  return { pos, neg, hasNegative };
}

export function stackedBarValueRange(
  series: readonly OoxmlChartSeries[],
  percentStacked: boolean,
): ValueRange {
  const count = Math.max(0, ...series.map((s) => s.values.length));
  if (count === 0) return { minVal: 0, maxVal: percentStacked ? 100 : 1 };
  let minTotal = 0;
  let maxTotal = 0;
  let hasNegative = false;
  for (let i = 0; i < count; i++) {
    const t = categorySignedTotals(series, i, percentStacked);
    if (t.hasNegative) hasNegative = true;
    maxTotal = Math.max(maxTotal, t.pos);
    minTotal = Math.min(minTotal, t.neg);
  }
  if (percentStacked) {
    return { minVal: hasNegative ? minTotal : 0, maxVal: maxTotal > 0 ? maxTotal : 100 };
  }
  return maxTotal === minTotal ? { minVal: 0, maxVal: 1 } : { minVal: minTotal, maxVal: maxTotal };
}

export function computeAxisRange(
  series: readonly OoxmlChartSeries[],
  stacked: boolean,
  percentStacked: boolean,
  chartType: OoxmlChart["type"],
): ValueRange {
  if (!stacked) return chartValueRange(series);
  const bars = series.filter((s) => (s.seriesType ?? chartType) === "bar");
  if (bars.length === 0) return chartValueRange(series);
  const barRange = stackedBarValueRange(bars, percentStacked);
  const lines = series.filter((s) => (s.seriesType ?? chartType) === "line");
  if (lines.length === 0) return barRange;
  const lineRange = chartValueRange(lines);
  return {
    minVal: Math.min(barRange.minVal, lineRange.minVal),
    maxVal: Math.max(barRange.maxVal, lineRange.maxVal),
  };
}

export function drawVerticalAxes(
  ctx: CanvasRenderingContext2D,
  cats: readonly string[],
  primaryRange: ValueRange,
  secondaryRange: ValueRange | null,
  percentStacked: boolean,
  plot: PlotRect,
): void {
  const { x, y, w, h } = plot;
  ctx.fillStyle = "#475569";
  ctx.font = "400 9px system-ui, sans-serif";
  ctx.textAlign = "right";
  const pMid = (primaryRange.maxVal + primaryRange.minVal) / 2;
  ctx.fillText(formatAxisTick(primaryRange.maxVal, percentStacked), x - 4, y + 6);
  ctx.fillText(formatAxisTick(pMid, percentStacked), x - 4, y + h / 2 + 3);
  ctx.fillText(formatAxisTick(primaryRange.minVal, percentStacked), x - 4, y + h);

  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + w, y + h);
  if (secondaryRange) {
    ctx.moveTo(x + w, y);
    ctx.lineTo(x + w, y + h);
  }
  ctx.stroke();

  if (secondaryRange) {
    ctx.textAlign = "left";
    const sMid = (secondaryRange.maxVal + secondaryRange.minVal) / 2;
    ctx.fillText(formatAxisTick(secondaryRange.maxVal), x + w + 4, y + 6);
    ctx.fillText(formatAxisTick(sMid), x + w + 4, y + h / 2 + 3);
    ctx.fillText(formatAxisTick(secondaryRange.minVal), x + w + 4, y + h);
  }

  if (cats.length > 0) {
    ctx.textAlign = "center";
    const step = w / cats.length;
    for (let i = 0; i < cats.length; i++) {
      ctx.fillText((cats[i] ?? "").slice(0, 8), x + (i + 0.5) * step, y + h + 11);
    }
  }
  ctx.textAlign = "left";
}

export function drawHorizontalAxes(
  ctx: CanvasRenderingContext2D,
  cats: readonly string[],
  range: ValueRange,
  percentStacked: boolean,
  plot: PlotRect,
): void {
  const { x, y, w, h } = plot;
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.stroke();

  ctx.fillStyle = "#475569";
  ctx.font = "400 9px system-ui, sans-serif";
  ctx.textAlign = "center";
  const mid = (range.maxVal + range.minVal) / 2;
  ctx.fillText(formatAxisTick(range.minVal, percentStacked), x, y + h + 11);
  ctx.fillText(formatAxisTick(mid, percentStacked), x + w / 2, y + h + 11);
  ctx.fillText(formatAxisTick(range.maxVal, percentStacked), x + w, y + h + 11);

  if (cats.length > 0) {
    ctx.textAlign = "right";
    const step = h / cats.length;
    for (let i = 0; i < cats.length; i++) {
      ctx.fillText((cats[i] ?? "").slice(0, 9), x - 4, y + (i + 0.5) * step + 3);
    }
  }
  ctx.textAlign = "left";
}
