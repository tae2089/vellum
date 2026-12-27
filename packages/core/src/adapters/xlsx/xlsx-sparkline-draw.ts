import type { XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxSparklineStyle } from "./xlsx-sparkline-style.js";
import type { XlsxSheet, XlsxSparkline } from "./xlsx-types.js";

interface Bounds {
  min: number;
  max: number;
}

interface Plot {
  x: number;
  y: number;
  w: number;
  h: number;
  axis: Bounds;
  /** One slot per source cell, in data order. */
  slots: ReadonlyArray<number | null>;
  /** Range of the sparkline's own data, used for the high and low points. */
  data: Bounds;
  first: number;
  last: number;
}

type GroupBounds = Map<XlsxSparklineStyle, Bounds>;

function slotsOf(sp: XlsxSparkline): ReadonlyArray<number | null> {
  return sp.style.emptyCells === "zero" ? sp.values.map((v) => v ?? 0) : sp.values;
}

function boundsOf(slots: ReadonlyArray<number | null>): Bounds {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of slots) {
    if (v === null) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

function groupBounds(sparklines: readonly XlsxSparkline[]): GroupBounds {
  const out: GroupBounds = new Map();
  for (const sp of sparklines) {
    if (!sp.style.sharedMin && !sp.style.sharedMax) continue;
    const own = boundsOf(slotsOf(sp));
    const group = out.get(sp.style) ?? own;
    out.set(sp.style, {
      min: Math.min(group.min, own.min),
      max: Math.max(group.max, own.max),
    });
  }
  return out;
}

function axisBounds(sp: XlsxSparkline, data: Bounds, group: Bounds | undefined): Bounds {
  const { style } = sp;
  let min = style.sharedMin && group ? group.min : data.min;
  let max = style.sharedMax && group ? group.max : data.max;
  if (sp.type !== "line") {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  min = style.manualMin ?? min;
  max = style.manualMax ?? max;
  if (max > min) return { min, max };
  return style.manualMin === undefined && style.manualMax !== undefined
    ? { min: max - 1, max }
    : { min, max: min + 1 };
}

function yOf(plot: Plot, value: number): number {
  const { min, max } = plot.axis;
  return plot.y + plot.h - ((value - min) / (max - min)) * plot.h;
}

function clampToAxis(plot: Plot, value: number): number {
  return Math.max(plot.axis.min, Math.min(plot.axis.max, value));
}

/** Colour of a highlighted point, or `undefined` when no highlight applies to it. */
function highlightColor(
  style: XlsxSparklineStyle,
  plot: Plot,
  value: number,
  index: number,
): string | undefined {
  if (style.highColor && value === plot.data.max) return style.highColor;
  if (style.lowColor && value === plot.data.min) return style.lowColor;
  if (style.firstColor && index === plot.first) return style.firstColor;
  if (style.lastColor && index === plot.last) return style.lastColor;
  return value < 0 ? style.negativeColor : undefined;
}

function drawBars(ctx: CanvasRenderingContext2D, sp: XlsxSparkline, plot: Plot): void {
  const { style } = sp;
  const slotW = plot.w / plot.slots.length;
  const barW = Math.max(Math.min(2, slotW), slotW - 1);
  const midY = plot.y + plot.h / 2;
  const base = yOf(plot, clampToAxis(plot, 0));
  plot.slots.forEach((v, i) => {
    if (v === null || v === 0) return;
    const x = plot.x + (style.rightToLeft ? plot.slots.length - 1 - i : i) * slotW;
    ctx.fillStyle = highlightColor(style, plot, v, i) ?? style.color;
    if (sp.type === "stacked") {
      const h = Math.max(1, plot.h / 2 - 2);
      ctx.fillRect(x, v > 0 ? midY - 1 - h : midY + 1, barW, h);
      return;
    }
    const end = yOf(plot, clampToAxis(plot, v));
    const h = Math.max(1, Math.abs(end - base));
    const top = end < base || (end === base && v > 0) ? base - h : base;
    ctx.fillRect(x, Math.max(plot.y, Math.min(plot.y + plot.h - h, top)), barW, h);
  });
}

function drawDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** Keeps values beyond a fixed axis from being painted over neighbouring cells. */
function clipToPlot(ctx: CanvasRenderingContext2D, plot: Plot, margin: number): void {
  if (plot.data.min >= plot.axis.min && plot.data.max <= plot.axis.max) return;
  ctx.beginPath();
  ctx.rect(plot.x - margin, plot.y - margin, plot.w + margin * 2, plot.h + margin * 2);
  ctx.clip();
}

function drawLine(ctx: CanvasRenderingContext2D, sp: XlsxSparkline, plot: Plot): void {
  const { style } = sp;
  const { slots } = plot;
  const xOf = (i: number) => {
    const at = slots.length === 1 ? 0.5 : i / (slots.length - 1);
    return plot.x + (style.rightToLeft ? 1 - at : at) * plot.w;
  };
  clipToPlot(ctx, plot, 3);
  ctx.strokeStyle = style.color;
  ctx.lineWidth = Math.min(style.lineWidth, plot.h);
  ctx.beginPath();
  let connected = false;
  slots.forEach((v, i) => {
    if (v === null) {
      if (style.emptyCells !== "span") connected = false;
      return;
    }
    if (connected) ctx.lineTo(xOf(i), yOf(plot, v));
    else ctx.moveTo(xOf(i), yOf(plot, v));
    connected = true;
  });
  ctx.stroke();
  const markerR = Math.min(ctx.lineWidth / 2 + 1.2, plot.h / 2);
  slots.forEach((v, i) => {
    if (v === null) return;
    const marker = highlightColor(style, plot, v, i) ?? style.markerColor;
    if (marker) drawDot(ctx, xOf(i), yOf(plot, v), markerR, marker);
    else if (isIsolated(style, plot, i)) {
      drawDot(ctx, xOf(i), yOf(plot, v), Math.max(1, ctx.lineWidth / 2), style.color);
    }
  });
}

/** A point with no neighbour to connect to would otherwise leave no trace of its value. */
function isIsolated(style: XlsxSparklineStyle, plot: Plot, i: number): boolean {
  if (style.emptyCells === "span") return plot.first === plot.last;
  return (plot.slots[i - 1] ?? null) === null && (plot.slots[i + 1] ?? null) === null;
}

function drawAxis(ctx: CanvasRenderingContext2D, sp: XlsxSparkline, plot: Plot): void {
  const crossesZero = plot.axis.min <= 0 && plot.axis.max >= 0;
  if (!sp.style.axisColor || (sp.type !== "stacked" && !crossesZero)) return;
  const y = sp.type === "stacked" ? plot.y + plot.h / 2 : yOf(plot, 0);
  ctx.strokeStyle = sp.style.axisColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plot.x, y);
  ctx.lineTo(plot.x + plot.w, y);
  ctx.stroke();
}

function drawSparkline(
  ctx: CanvasRenderingContext2D,
  sp: XlsxSparkline,
  rect: { x: number; y: number; w: number; h: number },
  group: Bounds | undefined,
): void {
  const slots = slotsOf(sp);
  const first = slots.findIndex((v) => v !== null);
  if (first < 0) return;
  const data = boundsOf(slots);
  const last = slots.reduce<number>((at, v, i) => (v === null ? at : i), first);
  const plot: Plot = { ...rect, slots, data, first, last, axis: axisBounds(sp, data, group) };
  ctx.save();
  drawAxis(ctx, sp, plot);
  if (sp.type === "line") drawLine(ctx, sp, plot);
  else drawBars(ctx, sp, plot);
  ctx.restore();
}

/** Draws cell sparklines (line, column, stacked win/loss) inside target cell bounds (#1696). */
export function drawSheetSparklines(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
): void {
  const sparklines = sheet.sparklines ?? [];
  if (sparklines.length === 0) return;
  const groups = groupBounds(sparklines);
  for (const sp of sparklines) {
    if (sp.row < layout.rowStart || sp.row >= layout.rowEnd) continue;
    const x = layout.colXs[sp.col];
    const y = layout.rowYs[sp.row - layout.rowStart];
    const w = layout.colWidths[sp.col] ?? 0;
    const h = layout.rowHeights[sp.row - layout.rowStart] ?? 0;
    if (x === undefined || y === undefined || w < 10 || h < 8) continue;
    drawSparkline(ctx, sp, { x: x + 3, y: y + 3, w: w - 6, h: h - 6 }, groups.get(sp.style));
  }
}
