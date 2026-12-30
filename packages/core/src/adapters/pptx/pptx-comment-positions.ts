import type { AnnotationPoint, AnnotationRect } from "../../annotation-types.js";

export type PptxCommentPosition = Partial<AnnotationPoint>;

// Only the fallback grid uses integer thousandths of a slide. Authored coordinates retain their precision.
const slide = 1000;
const markerWidth = 35;
const markerHeight = 45;
const rightMarginAnchor = 900;
const topMarginAnchor = 80;
const rowStep = 60;
const columnStep = markerWidth + rowStep - markerHeight;
const width = markerWidth / slide;
const height = markerHeight / slide;
const rightToLeft = Array.from(
  { length: Math.floor(rightMarginAnchor / columnStep) + 1 },
  (_, i) => (rightMarginAnchor - i * columnStep) / slide,
);
const topToBottom = Array.from(
  { length: Math.floor((slide - markerHeight - topMarginAnchor) / rowStep) + 1 },
  (_, i) => (topMarginAnchor + i * rowStep) / slide,
);

function overlapsAxis(a: number, b: number, extent: number): boolean {
  return a < b + extent && b < a + extent;
}

// Finds the first authored start whose end is past the candidate's start.
function overlapsSorted(starts: readonly number[], start: number, extent: number): boolean {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (starts[mid] + extent <= start) lo = mid + 1;
    else hi = mid;
  }
  return lo < starts.length && starts[lo] < start + extent;
}

function* slots(
  position: PptxCommentPosition,
  blockedRows: readonly number[][],
  blockedColumns: readonly number[][],
): Generator<AnnotationPoint> {
  if (position.y !== undefined) {
    for (const [i, x] of rightToLeft.entries()) {
      if (!overlapsSorted(blockedColumns[i], position.y, height)) yield { x, y: position.y };
    }
    return;
  }
  for (const x of position.x === undefined ? rightToLeft : [position.x]) {
    for (const [i, y] of topToBottom.entries()) {
      if (!overlapsSorted(blockedRows[i], x, width)) yield { x, y };
    }
  }
}

/** Reserves authored anchors up front and fills missing coordinates in document order. */
export function placePptxComments(positions: readonly PptxCommentPosition[]): AnnotationRect[] {
  const authored = positions.filter(
    (point): point is AnnotationPoint => point.x !== undefined && point.y !== undefined,
  );
  if (authored.length === positions.length)
    return authored.map((point) => ({ ...point, width, height }));
  const blockedRows = topToBottom.map((y) =>
    authored
      .filter((point) => overlapsAxis(y, point.y, height))
      .map((point) => point.x)
      .sort((a, b) => a - b),
  );
  const blockedColumns = rightToLeft.map((x) =>
    authored
      .filter((point) => overlapsAxis(x, point.x, width))
      .map((point) => point.y)
      .sort((a, b) => a - b),
  );
  const freeSlots = slots({}, blockedRows, blockedColumns);
  const placed: AnnotationPoint[] = [];
  return positions.map(({ x, y }) => {
    if (x !== undefined && y !== undefined) return { x, y, width, height };
    const candidates =
      x === undefined && y === undefined ? freeSlots : slots({ x, y }, blockedRows, blockedColumns);
    for (let slot = candidates.next(); !slot.done; slot = candidates.next()) {
      const next = slot.value;
      if (
        placed.some(
          (point) => overlapsAxis(next.x, point.x, width) && overlapsAxis(next.y, point.y, height),
        )
      )
        continue;
      placed.push(next);
      return { ...next, width, height };
    }
    // The bounded grid is full for these coordinates. The review panel retains each comment.
    return { x: x ?? rightToLeft[0], y: y ?? topToBottom[0], width, height };
  });
}
