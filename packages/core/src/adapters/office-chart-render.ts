import type { OoxmlChart, OoxmlChartSeries, OoxmlChartType } from "./office-charts-omml.js";

const CHART_PALETTE = ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"];

function chartValueRange(series: readonly OoxmlChartSeries[]): { minVal: number; maxVal: number } {
  const nums = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const minVal = Math.min(0, ...nums);
  const maxVal = Math.max(0, ...nums);
  if (maxVal === minVal) return { minVal: 0, maxVal: 1 };
  return { minVal, maxVal };
}

function drawAxisTicksAndCategories(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const { minVal, maxVal } = chartValueRange(chart.series);
  ctx.fillStyle = "#475569";
  ctx.font = "400 9px system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(String(Number(maxVal.toFixed(1))), x - 4, y + 6);
  ctx.fillText(String(Number(((maxVal + minVal) / 2).toFixed(1))), x - 4, y + h / 2 + 3);
  ctx.fillText(String(Number(minVal.toFixed(1))), x - 4, y + h);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.stroke();

  const cats = chart.series.find((s) => s.categories.length > 0)?.categories ?? [];
  if (cats.length > 0) {
    ctx.textAlign = "center";
    const step = w / cats.length;
    for (let i = 0; i < cats.length; i++) {
      ctx.fillText((cats[i] ?? "").slice(0, 8), x + (i + 0.5) * step, y + h + 11);
    }
  }
  ctx.textAlign = "left";
}

function drawLegend(
  ctx: CanvasRenderingContext2D,
  series: readonly OoxmlChartSeries[],
  x: number,
  y: number,
  w: number,
): void {
  if (series.length === 0) return;
  let cx = x;
  ctx.font = "400 9px system-ui, sans-serif";
  ctx.textAlign = "left";
  for (let i = 0; i < series.length && cx < x + w - 20; i++) {
    const color = CHART_PALETTE[i % CHART_PALETTE.length] ?? "#2563eb";
    const label = (series[i]?.name ?? `S${i + 1}`).slice(0, 14);
    ctx.fillStyle = color;
    ctx.fillRect(cx, y - 7, 7, 7);
    ctx.fillStyle = "#334155";
    ctx.fillText(label, cx + 10, y);
    cx += 18 + label.length * 5.2;
  }
}

function renderBarSeries(
  ctx: CanvasRenderingContext2D,
  series: readonly OoxmlChartSeries[],
  minVal: number,
  maxVal: number,
  x: number,
  y: number,
  w: number,
  h: number,
  colorOffset = 0,
): void {
  const span = maxVal - minVal;
  const zeroY = y + (maxVal / span) * h;
  const count = Math.max(1, ...series.map((s) => s.values.length));
  const sc = Math.max(1, series.length);
  const groupW = w / count;
  const barW = Math.max(2, (groupW * 0.72) / sc);
  for (let i = 0; i < count; i++) {
    for (let s = 0; s < series.length; s++) {
      const val = series[s]?.values[i];
      if (val === undefined || !Number.isFinite(val)) continue;
      const barH = (Math.abs(val) / span) * h;
      ctx.fillStyle = CHART_PALETTE[(s + colorOffset) % CHART_PALETTE.length] ?? "#2563eb";
      const bx = x + i * groupW + groupW * 0.14 + s * barW;
      const by = val >= 0 ? zeroY - barH : zeroY;
      ctx.fillRect(bx, by, barW, barH);
    }
  }
}

function renderLineSeries(
  ctx: CanvasRenderingContext2D,
  series: readonly OoxmlChartSeries[],
  minVal: number,
  maxVal: number,
  x: number,
  y: number,
  w: number,
  h: number,
  colorOffset = 0,
): void {
  const span = maxVal - minVal;
  for (let s = 0; s < series.length; s++) {
    const values = series[s]?.values ?? [];
    if (values.length === 0) continue;
    const stepX = values.length > 1 ? w / (values.length - 1) : 0;
    ctx.strokeStyle = CHART_PALETTE[(s + colorOffset) % CHART_PALETTE.length] ?? "#2563eb";
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === undefined || !Number.isFinite(v)) {
        started = false;
        continue;
      }
      const px = x + i * stepX;
      const py = y + ((maxVal - v) / span) * h;
      if (!started) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
      started = true;
    }
    ctx.stroke();
  }
}

function renderPieSeries(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const values = (chart.series[0]?.values ?? []).map((v) =>
    Number.isFinite(v) ? Math.max(0, v) : 0,
  );
  const total = values.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const radius = Math.max(8, Math.min(w, h) / 2 - 4);
  let angle = -Math.PI / 2;
  for (let i = 0; i < values.length; i++) {
    const slice = (Math.max(0, values[i] ?? 0) / total) * Math.PI * 2;
    ctx.fillStyle = CHART_PALETTE[i % CHART_PALETTE.length] ?? "#2563eb";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, angle, angle + slice);
    ctx.closePath();
    ctx.fill();
    angle += slice;
  }
}

function drawUnsupportedChart(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.fillStyle = "#64748b";
  ctx.font = "500 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  const label = chart.unsupportedType
    ? `Unsupported chart (${chart.unsupportedType})`
    : "Unsupported chart";
  ctx.fillText(label, x + w / 2, y + h / 2);
  ctx.textAlign = "left";
}

function hasType(series: readonly OoxmlChartSeries[], t: OoxmlChartType): boolean {
  return series.some((s) => s.seriesType === t);
}

function renderCartesianPlot(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plotX: number,
  plotY: number,
  plotW: number,
  plotH: number,
): void {
  drawAxisTicksAndCategories(ctx, chart, plotX, plotY, plotW, plotH);
  const { minVal, maxVal } = chartValueRange(chart.series);
  const barSeries = chart.series.filter((s) => (s.seriesType ?? chart.type) === "bar");
  const lineSeries = chart.series.filter((s) => (s.seriesType ?? chart.type) === "line");
  if (barSeries.length > 0) {
    renderBarSeries(ctx, barSeries, minVal, maxVal, plotX, plotY, plotW, plotH, 0);
  }
  if (lineSeries.length > 0 || (chart.type === "line" && !hasType(chart.series, "bar"))) {
    renderLineSeries(
      ctx,
      lineSeries.length > 0 ? lineSeries : chart.series,
      minVal,
      maxVal,
      plotX,
      plotY,
      plotW,
      plotH,
      barSeries.length,
    );
  }
}

/** Renders a parsed OOXML chart onto a 2D Canvas with legend, category labels, axis ticks, and combo support (#1027). */
export function renderOoxmlChartToCanvas(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  bounds: { x: number; y: number; width: number; height: number },
): void {
  const padTop = chart.title ? 24 : 12;
  const hasLegend = chart.type !== "unsupported" && chart.series.length > 0;
  const isBoxedPlot = chart.type !== "pie" && chart.type !== "unsupported";
  const padBot = isBoxedPlot ? (hasLegend ? 38 : 24) : 16;
  const padLeft = isBoxedPlot ? 36 : 16;
  const plotX = bounds.x + padLeft;
  const plotY = bounds.y + padTop;
  const plotW = Math.max(20, bounds.width - padLeft - 14);
  const plotH = Math.max(20, bounds.height - padTop - padBot);

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
  if (chart.title) {
    ctx.fillStyle = "#0f172a";
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(chart.title, bounds.x + bounds.width / 2, bounds.y + 15);
    ctx.textAlign = "left";
  }

  if (chart.type === "unsupported") drawUnsupportedChart(ctx, chart, plotX, plotY, plotW, plotH);
  else if (chart.type === "pie") renderPieSeries(ctx, chart, plotX, plotY, plotW, plotH);
  else renderCartesianPlot(ctx, chart, plotX, plotY, plotW, plotH);
  if (hasLegend) drawLegend(ctx, chart.series, plotX, bounds.y + bounds.height - 6, plotW);
  ctx.restore();
}
