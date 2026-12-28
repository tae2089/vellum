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
  const wraps: Wrap[] = collectFloatRectsFromCells(page).filter(
    (r) => bottom > r.y && y < r.y + r.height && r.x < right && r.x + r.width > left,
  );
  if (!wraps.length) return { segments: [{ x: left, width }], below: y };
  let free: Segment[] = [{ x: left, width }];
  for (const wrap of wraps) free = around(free, wrap, left, right);
  return {
    segments: free.filter((part) => part.width >= MIN_SEGMENT_PT),
    below: Math.min(...wraps.map((w) => w.y + w.height)),
  };
}
