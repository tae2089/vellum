import type { XlsxDataBarOptions, XlsxExtendedBarOptions } from "./xlsx-cf-rules.js";
import { blendHexColors } from "./xlsx-colors.js";

/** A data bar ready to paint. Positions and lengths are shares of the usable cell width. */
export interface XlsxDataBar {
  ratio: number;
  color: string;
  /** Left edge; 0 when absent. */
  start?: number;
  /** Second gradient colour and the side it lies on. Solid fill when absent. */
  fade?: { color: string; towardsLeft: boolean };
  borderColor?: string;
  axis?: { at: number; color: string };
  hideValue?: boolean;
}

interface BarEnds {
  min: number;
  max: number;
}

/** How much of the bar colour is left at the far end of a gradient bar. */
const FADED_COLOR_SHARE = 0.1;

function share(val: number, from: number, to: number): number {
  return from === to ? 1 : Math.max(0, Math.min(1, (val - from) / (to - from)));
}

/** Share of the cell width left of the zero axis, or `null` when bars have no axis. */
function axisShare(ends: BarEnds, position: XlsxExtendedBarOptions["axisPosition"] | undefined) {
  if (position === undefined || position === "none") return null;
  if (position === "middle") return 0.5;
  if (ends.min >= 0) return 0;
  if (ends.max <= 0) return 1;
  return -ends.min / (ends.max - ends.min);
}

function barSpan(val: number, ends: BarEnds, bar: XlsxDataBarOptions, axis: number | null) {
  const length = (part: number) => (bar.minLength + (bar.maxLength - bar.minLength) * part) / 100;
  if (axis === null)
    return { start: 0, ratio: Math.max(0, length(share(val, ends.min, ends.max))) };
  if (val === 0 && axis > 0 && axis < 1) return { start: axis, ratio: 0 };
  const isMiddle = bar.extended?.axisPosition === "middle";
  const limit = Math.max(Math.abs(ends.min), Math.abs(ends.max));
  // With every value at or below zero the axis is the right edge, and zero belongs to that side.
  if (val < 0 || axis === 1) {
    const part = isMiddle ? share(val, 0, -limit) : share(val, Math.min(0, ends.max), ends.min);
    const ratio = Math.max(0, axis * length(part));
    return { start: axis - ratio, ratio };
  }
  const part = isMiddle ? share(val, 0, limit) : share(val, Math.max(0, ends.min), ends.max);
  return { start: axis, ratio: Math.max(0, (1 - axis) * length(part)) };
}

/** Works out where the bar of one cell starts and ends and how it is coloured. */
export function layoutXlsxDataBar(
  val: number,
  ends: BarEnds,
  positiveColor: string,
  bar: XlsxDataBarOptions,
  sheetRightToLeft: boolean,
): XlsxDataBar {
  const { extended } = bar;
  const axis = axisShare(ends, extended?.axisPosition);
  const { start, ratio } = barSpan(val, ends, bar, axis);
  const direction = extended?.direction ?? "context";
  const mirrored = direction === "context" ? sheetRightToLeft : direction === "rightToLeft";
  const isNegative = val < 0;
  const color = (isNegative ? extended?.negativeColor : undefined) ?? positiveColor;
  const borderColor = isNegative ? extended?.negativeBorderColor : extended?.borderColor;
  const growsLeft = axis !== null && (isNegative || axis === 1);
  return {
    ratio,
    color,
    start: mirrored ? 1 - start - ratio : start,
    ...(extended?.gradient
      ? {
          fade: {
            color: blendHexColors(color, "#ffffff", FADED_COLOR_SHARE),
            towardsLeft: growsLeft !== mirrored,
          },
        }
      : {}),
    ...(borderColor ? { borderColor } : {}),
    ...(extended && axis !== null && axis > 0 && axis < 1
      ? { axis: { at: mirrored ? 1 - axis : axis, color: extended.axisColor } }
      : {}),
    ...(bar.hideValue ? { hideValue: true } : {}),
  };
}

function barFill(ctx: CanvasRenderingContext2D, bar: XlsxDataBar, x: number, w: number) {
  if (!bar.fade) return bar.color;
  const { color, towardsLeft } = bar.fade;
  const gradient = ctx.createLinearGradient(towardsLeft ? x + w : x, 0, towardsLeft ? x : x + w, 0);
  gradient.addColorStop(0, bar.color);
  gradient.addColorStop(1, color);
  return gradient;
}

function drawAxis(
  ctx: CanvasRenderingContext2D,
  color: string,
  x: number,
  rect: { y: number; h: number },
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(x, rect.y);
  ctx.lineTo(x, rect.y + rect.h);
  ctx.stroke();
  ctx.restore();
}

/** Paints a conditional-formatting data bar behind the cell text. */
export function drawXlsxDataBar(
  ctx: CanvasRenderingContext2D,
  bar: XlsxDataBar | undefined,
  rect: { x: number; y: number; w: number; h: number },
): void {
  if (!bar) return;
  const left = rect.x + 2;
  const width = Math.max(0, rect.w - 4);
  if (bar.ratio > 0) {
    const x = left + width * (bar.start ?? 0);
    const w = width * bar.ratio;
    const y = rect.y + 3;
    const h = Math.max(4, rect.h - 6);
    ctx.fillStyle = barFill(ctx, bar, x, w);
    ctx.fillRect(x, y, w, h);
    if (bar.borderColor) {
      ctx.save();
      ctx.strokeStyle = bar.borderColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
      ctx.restore();
    }
  }
  if (bar.axis) drawAxis(ctx, bar.axis.color, left + width * bar.axis.at, rect);
}
