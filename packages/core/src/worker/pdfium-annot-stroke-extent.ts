import type { PdfBox } from "./pdfium-redaction.js";

interface Point {
  x: number;
  y: number;
}

/** The narrowest stroke the appearance is drawn with, in points. */
export const MIN_STROKE_WIDTH_PT = 0.5;

/** Default miter limit of a PDF page (ISO 32000-1 8.4.3.5). */
const MITER_LIMIT = 10;

/** Corners of an open arrow head whose tip is at `tip`, or nothing for a line without length. */
export function arrowWings(from: Point, tip: Point, width: number): [Point, Point] | null {
  const len = Math.hypot(tip.x - from.x, tip.y - from.y);
  if (len <= 1) return null;
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const headLen = Math.min(len * 0.4, Math.max(8, width * 4));
  const spread = Math.PI / 6;
  const wing = (at: number) => ({
    x: tip.x - headLen * Math.cos(at),
    y: tip.y - headLen * Math.sin(at),
  });
  return [wing(angle - spread), wing(angle + spread)];
}

function miterTip(before: Point, at: Point, after: Point, radius: number): Point | null {
  const a = Math.hypot(before.x - at.x, before.y - at.y);
  const b = Math.hypot(after.x - at.x, after.y - at.y);
  if (!a || !b) return null;
  const x = (before.x - at.x) / a + (after.x - at.x) / b;
  const y = (before.y - at.y) / a + (after.y - at.y) / b;
  // The sum of the unit vectors is 2·cos(θ/2) long, θ being the angle of the corner.
  const sum = Math.hypot(x, y);
  const sinHalf = Math.sqrt(Math.max(0, 1 - (sum / 2) ** 2));
  if (!sum || sinHalf * MITER_LIMIT < 1) return null;
  const reach = radius / sinHalf / sum;
  return { x: at.x - x * reach, y: at.y - y * reach };
}

/** Everything a mitered stroke along `points` can paint, together with `box`. */
export function strokeExtent(
  box: PdfBox,
  points: readonly Point[],
  closed: boolean,
  width: number,
): PdfBox {
  const radius = width / 2;
  const out = { ...box };
  const include = (p: Point, r: number) => {
    out.left = Math.min(out.left, p.x - r);
    out.right = Math.max(out.right, p.x + r);
    out.bottom = Math.min(out.bottom, p.y - r);
    out.top = Math.max(out.top, p.y + r);
  };
  points.forEach((point, i) => {
    include(point, radius);
    const before = points[i - 1] ?? (closed ? points[points.length - 1] : undefined);
    const after = points[i + 1] ?? (closed ? points[0] : undefined);
    const tip = before && after && miterTip(before, point, after, radius);
    if (tip) include(tip, 0);
  });
  return out;
}
