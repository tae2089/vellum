import type { XlsxGradientFill } from "../xlsx-types.js";

/** A `type="path"` fill spreads from an inner rectangle, given as fractions of the cell (#2944). */
export type XlsxPathGradientFill = XlsxGradientFill & {
  path?: { left: number; right: number; top: number; bottom: number };
};

type Point = readonly [number, number];

interface Side {
  /** Outer edge, then the matching inner edge walked back. */
  corners: readonly Point[];
  from: Point;
  to: Point;
}

function sides(
  { x, y, w, h }: { x: number; y: number; w: number; h: number },
  path: NonNullable<XlsxPathGradientFill["path"]>,
): Side[] {
  const [l, r] = [x + w * path.left, x + w * path.right];
  const [t, b] = [y + h * path.top, y + h * path.bottom];
  const outer: Point[] = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  const inner: Point[] = [
    [l, t],
    [r, t],
    [r, b],
    [l, b],
  ];
  // Each side's gradient runs straight across it, from the inner edge to the cell's edge.
  const runs: [Point, Point][] = [
    [
      [x, t],
      [x, y],
    ],
    [
      [r, y],
      [x + w, y],
    ],
    [
      [x, b],
      [x, y + h],
    ],
    [
      [l, y],
      [x, y],
    ],
  ];
  return runs.map(([from, to], i) => {
    const next = (i + 1) % 4;
    return {
      corners: [outer[i], outer[next], inner[next], inner[i]],
      from,
      to,
    } as Side;
  });
}

export function fillPathGradient(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  gradient: XlsxPathGradientFill,
): boolean {
  const { path, stops } = gradient;
  if (!path) return false;
  // The inner rectangle keeps the first colour; it also closes the seams between the sides.
  ctx.fillStyle = stops[0]?.color ?? "#000000";
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  for (const { corners, from, to } of sides(rect, path)) {
    if (from[0] === to[0] && from[1] === to[1]) continue;
    const linear = ctx.createLinearGradient(...from, ...to);
    for (const stop of stops) linear.addColorStop(stop.position, stop.color);
    ctx.fillStyle = linear;
    ctx.beginPath();
    for (const [i, point] of corners.entries()) {
      if (i === 0) ctx.moveTo(...point);
      else ctx.lineTo(...point);
    }
    ctx.closePath();
    ctx.fill();
  }
  return true;
}
