import { type MathMeasure, mathBox } from "./box.js";
import type { MathItem } from "./items.js";

/** The fields of a run style a stacked formula needs; the run's text stays linear. */
export interface MathRunStyle {
  math?: MathItem[];
  fontSize: number;
}

/** The text baseline of a line stands this far below its top. */
const BASELINE = 0.85;

export function mathRunWidth<S extends MathRunStyle>(
  style: S,
  measure: (text: string, style: S) => number,
): number {
  const plain: MathMeasure = (text, size) =>
    measure(text, { ...style, math: undefined, fontSize: size });
  return mathBox(style.math ?? [], style.fontSize, plain).width;
}

/** The line height that keeps the next line clear of the denominator. */
export function mathRunHeight(style: MathRunStyle): number {
  if (!style.math) return 0;
  // Heights do not depend on widths, so none are measured here.
  const { descent } = mathBox(style.math, style.fontSize, () => 0);
  return style.fontSize * (BASELINE + 0.15) + descent;
}

/** Paints with the context's font and colour already set for the run. */
export function paintMathRun(
  ctx: CanvasRenderingContext2D,
  x: number,
  baseline: number,
  style: MathRunStyle,
): void {
  const measure: MathMeasure = (text, size) => {
    ctx.font = ctx.font.replace(/\d+(?:\.\d+)?px/, `${size}px`);
    return ctx.measureText(text).width;
  };
  const font = ctx.font;
  const box = mathBox(style.math ?? [], style.fontSize, measure);
  ctx.font = font;
  ctx.save();
  box.paint(ctx, x, baseline);
  ctx.restore();
}
