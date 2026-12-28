import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "../docx-xml.js";

/** A linear `w14:gradFill` of text: its colours along a direction in degrees (#3720). */
export interface TextGradient {
  stops: Array<{ at: number; color: string }>;
  angle: number;
}

const MAX_STOPS = 16;

/** The colour of one stop, with `w14:alpha`, a transparency, as two more hex digits. */
export function effectColor(xml: string): string | null {
  const block = matchTagBlocks(xml, "w14:srgbClr")[0];
  const color = normalizeHexColor(getXmlAttr(block?.header ?? "", "w14:val"));
  const alpha = matchTagBlocks(block?.body ?? "", "w14:alpha")[0]?.header ?? "";
  const thinned = Number(getXmlAttr(alpha, "w14:val") ?? 0) / 100_000;
  if (!color || !(thinned > 0 && thinned <= 1)) return color;
  return `${color}${Math.round((1 - thinned) * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

export function parseTextGradient(fill: string): TextGradient | undefined {
  const gradient = matchTagBlocks(fill, "w14:gradFill")[0]?.body;
  if (!gradient) return;
  const stops = matchTagBlocks(gradient, "w14:gs")
    .slice(0, MAX_STOPS)
    .flatMap((stop) => {
      const color = effectColor(stop.body);
      const at = Number(getXmlAttr(stop.header, "w14:pos") ?? 0) / 100_000;
      return color && at >= 0 && at <= 1 ? [{ at, color }] : [];
    });
  if (stops.length < 2) return;
  const header = matchTagBlocks(gradient, "w14:lin")[0]?.header ?? "";
  const angle = Number(getXmlAttr(header, "w14:ang") ?? 0) / 60_000;
  return { stops, angle: Number.isFinite(angle) ? angle : 0 };
}

/**
 * The paint of a run filled with a gradient, running across its own box from left to right
 * at 0 degrees and downwards at 90. `baseline` is where the text is drawn.
 */
export function textGradientPaint(
  ctx: CanvasRenderingContext2D,
  gradient: TextGradient | undefined,
  x: number,
  baseline: number,
  width: number,
  size: number,
): CanvasGradient | undefined {
  if (!gradient || !(width > 0) || typeof ctx.createLinearGradient !== "function") return;
  const radians = (gradient.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const middle = { x: x + width / 2, y: baseline - size * 0.35 };
  const reach = (Math.abs(cos) * width + Math.abs(sin) * size) / 2;
  const paint = ctx.createLinearGradient(
    middle.x - cos * reach,
    middle.y - sin * reach,
    middle.x + cos * reach,
    middle.y + sin * reach,
  );
  for (const stop of gradient.stops) paint.addColorStop(stop.at, stop.color);
  return paint;
}
