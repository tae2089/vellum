import { graphemes } from "../../../graphemes.js";
import { mathRunHeight, mathRunWidth, paintMathRun } from "../../office-math/run-box.js";
import type { DocxRunStyle } from "../docx-types.js";

const BRACKETS = new Map([
  ["round", ["(", ")"]],
  ["square", ["[", "]"]],
  ["angle", ["〈", "〉"]],
  ["curly", ["{", "}"]],
]);

export function isEastAsianBox(style: DocxRunStyle): boolean {
  return Boolean(style.eastAsianLayout?.vert || style.eastAsianLayout?.combine);
}

export function isAtomicDocxRun(style: DocxRunStyle): boolean {
  return Boolean(style.math) || isEastAsianBox(style);
}

export const combinedRowOffsets = [-0.4, 0.1] as const;

export function combinedRows(text: string): [string, string] {
  const units = [...graphemes(text)];
  const mid = Math.ceil(units.length / 2);
  return [units.slice(0, mid).join(""), units.slice(mid).join("")];
}

export function eastAsianBoxWidth(
  text: string,
  style: DocxRunStyle,
  measure: (text: string, style: DocxRunStyle) => number,
): number {
  if (style.math) return mathRunWidth(style, measure);
  const layout = style.eastAsianLayout;
  const base = { ...style, eastAsianLayout: undefined };
  if (layout?.vert)
    return [...graphemes(text)].reduce((width, unit) => Math.max(width, measure(unit, base)), 0);
  const [top, bottom] = combinedRows(text);
  const half = { ...base, fontSize: style.fontSize * 0.5 };
  const marks = BRACKETS.get(layout?.brackets ?? "")?.join("") ?? "";
  return Math.max(measure(top, half), measure(bottom, half)) + measure(marks, base);
}

export function verticalBoxScale(count: number, style: DocxRunStyle): number {
  return style.eastAsianLayout?.vertCompress ? Math.min(1, 1.45 / (count + 0.25)) : 1;
}

export function eastAsianBoxHeight(text: string, style: DocxRunStyle): number {
  if (style.math) return mathRunHeight(style);
  if (!style.eastAsianLayout?.vert) return 0;
  const count = [...graphemes(text)].length;
  return (count + 0.25) * style.fontSize * verticalBoxScale(count, style);
}

function paintVerticalBox(
  ctx: CanvasRenderingContext2D,
  draw: (text: string, x: number, y: number) => void,
  display: string,
  middle: number,
  baseline: number,
  font: number,
  style: DocxRunStyle,
): void {
  const units = [...graphemes(display)];
  const scale = verticalBoxScale(units.length, style);
  if (scale < 1) {
    // Keep the top of the column fixed and squeeze along its reading axis only.
    const top = baseline - font * 0.85;
    ctx.translate(middle, top);
    ctx.scale(1, scale);
    for (const [row, unit] of units.entries()) draw(unit, 0, font * (0.85 + row));
  } else {
    for (const [row, unit] of units.entries()) draw(unit, middle, baseline + row * font);
  }
}

export function paintEastAsianBox(
  ctx: CanvasRenderingContext2D,
  display: string,
  x: number,
  y: number,
  width: number,
  font: number,
  style: DocxRunStyle,
): void {
  if (style.math) {
    paintMathRun(ctx, x, y, style);
    return;
  }
  const layout = style.eastAsianLayout;
  const draw = style.outline ? ctx.strokeText.bind(ctx) : ctx.fillText.bind(ctx);
  ctx.save();
  ctx.textAlign = "center";
  const middle = x + width / 2;
  if (layout?.vert) {
    paintVerticalBox(ctx, draw, display, middle, y, font, style);
  } else {
    const [left, right] = BRACKETS.get(layout?.brackets ?? "") ?? [];
    if (left) draw(left, x + ctx.measureText(left).width / 2, y);
    if (right) draw(right, x + width - ctx.measureText(right).width / 2, y);
    const [top, bottom] = combinedRows(display);
    ctx.font = ctx.font.replace(/\d+(?:\.\d+)?px/, `${font * 0.5}px`);
    draw(top, middle, y + font * combinedRowOffsets[0]);
    if (bottom) draw(bottom, middle, y + font * combinedRowOffsets[1]);
  }
  ctx.restore();
}
