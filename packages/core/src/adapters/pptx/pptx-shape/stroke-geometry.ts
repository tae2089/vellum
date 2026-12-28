import { getXmlAttr } from "../../docx/docx-xml.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { parseDrawingPercent } from "./drawing-percent.js";

export interface StrokeGeometry {
  join?: CanvasLineJoin;
  miterLimit?: number;
  inward?: boolean;
}

export function parseStrokeGeometry(header: string, body: string): StrokeGeometry | undefined {
  const tag = matchBalancedTags(body, ["a:round", "a:bevel", "a:miter"])[0];
  const inward = getXmlAttr(header, "algn") === "in";
  if (!tag && !inward) return undefined;
  const join = (tag?.tag.slice(2) ?? undefined) as CanvasLineJoin | undefined;
  const limit =
    tag?.tag === "a:miter" ? parseDrawingPercent(getXmlAttr(tag.attrs, "lim")) : undefined;
  return {
    ...(join ? { join } : {}),
    ...(limit !== undefined && limit > 0 ? { miterLimit: limit } : {}),
    ...(inward ? { inward } : {}),
  };
}

/** Use the current outline as the clip and stroke twice as wide to retain the inner half. */
export function withPptxStrokeGeometry(
  ctx: CanvasRenderingContext2D,
  box: { strokeGeometry?: StrokeGeometry },
  draw: (widthScale: number) => void,
): void {
  const style = box.strokeGeometry;
  if (!style) {
    draw(1);
    return;
  }
  ctx.save();
  try {
    if (style.join) ctx.lineJoin = style.join;
    if (style.miterLimit !== undefined) ctx.miterLimit = style.miterLimit;
    const clip = style.inward && typeof ctx.clip === "function";
    if (clip) ctx.clip();
    draw(clip ? 2 : 1);
  } finally {
    ctx.restore();
  }
}
