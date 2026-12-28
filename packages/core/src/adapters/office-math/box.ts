import type { MathItem } from "./items.js";

/** How wide a text is, in the units of `size`. */
export type MathMeasure = (text: string, size: number) => number;

/** A level of fraction is set this much smaller than the text around it. */
const SHRINK = 0.75;
/** Where the bar stands above the baseline, as a share of the outer size. */
const AXIS = 0.25;
const SIDE = 0.12;

export interface MathBox {
  width: number;
  /** Ink above and below the baseline. */
  ascent: number;
  descent: number;
  paint: (ctx: CanvasRenderingContext2D, x: number, baseline: number) => void;
}

const sized = (ctx: CanvasRenderingContext2D, size: number) => {
  ctx.font = ctx.font.replace(/\d+(?:\.\d+)?px/, `${size}px`);
};

function textBox(text: string, size: number, measure: MathMeasure): MathBox {
  return {
    width: measure(text, size),
    ascent: size * 0.8,
    descent: size * 0.2,
    paint: (ctx, x, baseline) => {
      sized(ctx, size);
      ctx.fillText(text, x, baseline);
    },
  };
}

function fractionBox(item: Exclude<MathItem, string>, size: number, measure: MathMeasure): MathBox {
  const small = size * SHRINK;
  const num = mathBox(item.num, small, measure);
  const den = mathBox(item.den, small, measure);
  const width = Math.max(num.width, den.width) + size * SIDE * 2;
  const bar = size * AXIS;
  const gap = size * 0.08;
  const above = bar + gap + num.descent;
  const below = gap + den.ascent - bar;
  return {
    width,
    ascent: above + num.ascent,
    descent: below + den.descent,
    paint: (ctx, x, baseline) => {
      num.paint(ctx, x + (width - num.width) / 2, baseline - above);
      den.paint(ctx, x + (width - den.width) / 2, baseline + below);
      if (!item.bar) return;
      const thick = Math.max(0.5, size * 0.05);
      ctx.fillRect(x + size * 0.04, baseline - bar - thick / 2, width - size * 0.08, thick);
    },
  };
}

/** Lays items side by side on one baseline (#3406). */
export function mathBox(items: MathItem[], size: number, measure: MathMeasure): MathBox {
  const parts = items.map((item) =>
    typeof item === "string" ? textBox(item, size, measure) : fractionBox(item, size, measure),
  );
  return {
    width: parts.reduce((sum, part) => sum + part.width, 0),
    ascent: Math.max(size * 0.8, ...parts.map((part) => part.ascent)),
    descent: Math.max(size * 0.2, ...parts.map((part) => part.descent)),
    paint: (ctx, x, baseline) => {
      let left = x;
      for (const part of parts) {
        ctx.save();
        ctx.textAlign = "left";
        part.paint(ctx, left, baseline);
        ctx.restore();
        left += part.width;
      }
    },
  };
}
