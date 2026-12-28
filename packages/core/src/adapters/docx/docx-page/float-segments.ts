import type { DocxLayoutPage } from "../docx-layout-types.js";
import { collectFloatRectsFromCells } from "../docx-table-float.js";

/** Which side of a floating object text may use; tables and frames use the larger one. */
export type WrapSide = "bothSides" | "left" | "right" | "largest";

interface Wrap {
  x: number;
  y: number;
  width: number;
  height: number;
  side?: WrapSide;
  outline?: Outline;
}

/** The polygon text flows around, in page points, and the room kept beside it. */
export interface Outline {
  points: Array<[number, number]>;
  left: number;
  right: number;
}

interface Segment {
  x: number;
  width: number;
}

const MIN_SEGMENT_PT = 60;

function cut(free: Segment[], from: number, to: number): Segment[] {
  return free.flatMap(({ x, width }) => {
    const end = x + width;
    return [
      { x, width: Math.min(end, from) - x },
      { x: Math.max(x, to), width: end - Math.max(x, to) },
    ].filter((part) => part.width > 0);
  });
}

/** How far left and right the polygon reaches between `top` and `bottom`, if it is there. */
function reach({ points }: Outline, top: number, bottom: number): [number, number] | undefined {
  const xs: number[] = [];
  for (const [i, [x1, y1]] of points.entries()) {
    const [x2, y2] = points[(i + 1) % points.length] ?? [x1, y1];
    // The part of this edge inside the band.
    const low = Math.max(top, Math.min(y1, y2));
    const high = Math.min(bottom, Math.max(y1, y2));
    if (low > high) continue;
    if (y1 === y2) xs.push(x1, x2);
    else for (const y of [low, high]) xs.push(x1 + ((x2 - x1) * (y - y1)) / (y2 - y1));
  }
  return xs.length ? [Math.min(...xs), Math.max(...xs)] : undefined;
}

/** The part of a wrap that a line between `top` and `bottom` has to keep off. */
function narrowed(wrap: Wrap, top: number, bottom: number): Wrap[] {
  const { outline } = wrap;
  if (!outline) return [wrap];
  const span = reach(outline, top, bottom);
  if (!span) return [];
  const x = span[0] - outline.left;
  return [{ ...wrap, x, width: span[1] + outline.right - x }];
}

function around(free: Segment[], wrap: Wrap, left: number, right: number): Segment[] {
  let side = wrap.side ?? "largest";
  if (side === "largest") side = wrap.x - left >= right - wrap.x - wrap.width ? "left" : "right";
  const from = side === "right" ? Number.NEGATIVE_INFINITY : wrap.x;
  const to = side === "left" ? Number.POSITIVE_INFINITY : wrap.x + wrap.width;
  return cut(free, from, to);
}

/**
 * The stretches of a line at `y` that no floating object covers, left to right.
 * With none left, `below` is where the next object ends.
 */
export function floatSegments(
  page: DocxLayoutPage,
  y: number,
  height: number,
  left: number,
  width: number,
): { segments: Segment[]; below: number } {
  const right = left + width;
  const bottom = y + Math.max(12, height);
  const wraps = (collectFloatRectsFromCells(page) as Wrap[])
    .filter((r) => bottom > r.y && y < r.y + r.height && r.x < right && r.x + r.width > left)
    .flatMap((r) => narrowed(r, y, bottom));
  if (!wraps.length) return { segments: [{ x: left, width }], below: y };
  let free: Segment[] = [{ x: left, width }];
  for (const wrap of wraps) free = around(free, wrap, left, right);
  return {
    segments: free.filter((part) => part.width >= MIN_SEGMENT_PT),
    below: Math.min(...wraps.map((w) => w.y + w.height)),
  };
}
