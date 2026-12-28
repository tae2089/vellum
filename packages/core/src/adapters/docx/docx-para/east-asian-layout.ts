import { graphemes } from "../../../graphemes.js";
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
  const layout = style.eastAsianLayout;
  const base = { ...style, eastAsianLayout: undefined };
  if (layout?.vert)
    return [...graphemes(text)].reduce((width, unit) => Math.max(width, measure(unit, base)), 0);
  const [top, bottom] = combinedRows(text);
  const half = { ...base, fontSize: style.fontSize * 0.5 };
  const marks = BRACKETS.get(layout?.brackets ?? "")?.join("") ?? "";
  return Math.max(measure(top, half), measure(bottom, half)) + measure(marks, base);
}

export function eastAsianBoxHeight(text: string, style: DocxRunStyle): number {
  return style.eastAsianLayout?.vert
    ? [...graphemes(text)].length * style.fontSize + style.fontSize * 0.25
    : 0;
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
  const layout = style.eastAsianLayout;
  const draw = style.outline ? ctx.strokeText.bind(ctx) : ctx.fillText.bind(ctx);
  ctx.save();
  ctx.textAlign = "center";
  const middle = x + width / 2;
  if (layout?.vert) {
    let index = 0;
    for (const unit of graphemes(display)) draw(unit, middle, y + index++ * font);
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
