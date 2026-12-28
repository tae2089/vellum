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
  through?: boolean;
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

type Span = [number, number];
type Edge = [number, number, number, number];

const edgesOf = ({ points }: Outline): Edge[] =>
  points.map(([x1, y1], i) => [x1, y1, ...(points[(i + 1) % points.length] ?? [x1, y1])]);

/** Where the part of each edge inside the band lies, left to right. */
function edgeSpans(edges: Edge[], top: number, bottom: number): Span[] {
  return edges.flatMap(([x1, y1, x2, y2]): Span[] => {
    const low = Math.max(top, Math.min(y1, y2));
    const high = Math.min(bottom, Math.max(y1, y2));
    if (low > high) return [];
    const at = (y: number) => (y1 === y2 ? x1 : x1 + ((x2 - x1) * (y - y1)) / (y2 - y1));
    const xs = y1 === y2 ? [x1, x2] : [at(low), at(high)];
    return [[Math.min(...xs), Math.max(...xs)]];
  });
}

/** The stretches inside the polygon at height `y`, by the even-odd rule. */
function insideSpans(edges: Edge[], y: number): Span[] {
  const xs = edges
    .filter(([, y1, , y2]) => y1 > y !== y2 > y)
    .map(([x1, y1, x2, y2]) => x1 + ((x2 - x1) * (y - y1)) / (y2 - y1))
    .sort((a, b) => a - b);
  return xs.flatMap((x, i): Span[] => (i % 2 ? [] : [[x, xs[i + 1] ?? x]]));
}

function union(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/**
 * What the polygon takes between `top` and `bottom`: its outer reach for a tight wrap, each
 * stretch of it for a through wrap, so that text can run into its hollows.
 */
function taken(outline: Outline, top: number, bottom: number): Span[] {
  const edges = edgesOf(outline);
  const spans = edgeSpans(edges, top, bottom);
  if (!spans.length) return [];
  if (!outline.through) {
    return [[Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))]];
  }
  return union([...spans, ...insideSpans(edges, (top + bottom) / 2)]);
}

/** The parts of a wrap that a line between `top` and `bottom` has to keep off. */
function narrowed(wrap: Wrap, top: number, bottom: number): Wrap[] {
  const { outline } = wrap;
  if (!outline) return [wrap];
  return taken(outline, top, bottom).map(([from, to]) => {
    const x = from - outline.left;
    return { ...wrap, x, width: to + outline.right - x };
  });
}

function around(free: Segment[], wrap: Wrap, left: number, right: number): Segment[] {
  let side = wrap.side ?? "largest";
  if (side === "largest") side = wrap.x - left >= right - wrap.x - wrap.width ? "left" : "right";
  const from = side === "right" ? Number.NEGATIVE_INFINITY : wrap.x;
  const to = side === "left" ? Number.POSITIVE_INFINITY : wrap.x + wrap.width;
  return cut(free, from, to);
}

/** The obstacles a whole paragraph gives way to; a polygon is left to each line (#3725). */
export function boxObstacles(page: DocxLayoutPage) {
  return { cells: page.cells, frameRects: page.frameRects?.filter((r) => !r.outline) };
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
