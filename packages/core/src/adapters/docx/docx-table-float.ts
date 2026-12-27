import type { LayoutCell, LayoutLine } from "./docx-layout-types.js";
import type { DocxTableFloatProps } from "./docx-types.js";

export interface FloatTableRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_WRAP_WIDTH_PT = 60;

/** Computes the padded bounding rect for a floating table so body text avoids overlapping it (#1706). */
export function buildFloatTableRect(
  originX: number,
  originY: number,
  tableWidth: number,
  tableHeight: number,
  floating: DocxTableFloatProps,
): FloatTableRect {
  const leftPad = floating.leftFromTextPt ?? 6;
  const rightPad = floating.rightFromTextPt ?? 6;
  const topPad = floating.topFromTextPt ?? 4;
  const bottomPad = floating.bottomFromTextPt ?? 4;
  return {
    x: originX - leftPad,
    y: originY - topPad,
    width: tableWidth + leftPad + rightPad,
    height: tableHeight + topPad + bottomPad,
  };
}

/** Collects floating table bounding boxes from `cells` on the current page. */
export function collectFloatRectsFromCells(
  cells: readonly Pick<LayoutCell, "floatRect">[],
): FloatTableRect[] {
  const rects: FloatTableRect[] = [];
  let current: FloatTableRect | null = null;
  for (const c of cells) {
    if (!c.floatRect) continue;
    const r = c.floatRect;
    if (
      current &&
      current.x === r.x &&
      current.y === r.y &&
      current.width === r.width &&
      current.height === r.height
    ) {
      continue;
    }
    current = r;
    rects.push(r);
  }
  return rects;
}

/** Computes horizontal band `[left, left + width]` avoiding floating tables overlapping `[y, y + estHeight]`. */
export function resolveFloatTableBand(
  cells: readonly Pick<LayoutCell, "floatRect">[],
  y: number,
  estHeight: number,
  colLeft: number,
  colWidth: number,
  lineWidth?: number,
): { x: number; width: number; pushBelowY?: number } {
  const rects = collectFloatRectsFromCells(cells);
  if (rects.length === 0) return { x: colLeft, width: colWidth };
  let left = colLeft;
  let right = colLeft + colWidth;
  let pushBelowY: number | undefined;
  const lineBottom = y + Math.max(12, estHeight);
  for (const r of rects) {
    if (lineBottom <= r.y || y >= r.y + r.height) continue;
    if (r.x >= right || r.x + r.width <= left) continue;
    const leftAvail = r.x - left;
    const rightAvail = right - (r.x + r.width);
    const fitsLeft = leftAvail >= Math.max(MIN_WRAP_WIDTH_PT, lineWidth ?? 0);
    const fitsRight = rightAvail >= Math.max(MIN_WRAP_WIDTH_PT, lineWidth ?? 0);
    if (fitsLeft && leftAvail >= rightAvail) {
      right = Math.min(right, r.x);
    } else if (fitsRight) {
      left = Math.max(left, r.x + r.width);
    } else {
      pushBelowY = Math.max(pushBelowY ?? 0, r.y + r.height);
    }
  }
  if (pushBelowY !== undefined) return { x: colLeft, width: colWidth, pushBelowY };
  return { x: left, width: Math.max(MIN_WRAP_WIDTH_PT, right - left) };
}

/** Positions a laid line avoiding any overlapping floating table rect (#1706). */
export function positionLineAroundFloats(
  cells: readonly Pick<LayoutCell, "floatRect">[],
  line: LayoutLine,
  y: number,
  baseLeft: number,
  availWidth: number,
  origX: number,
): { positioned: LayoutLine; nextY: number } {
  const fLine = resolveFloatTableBand(cells, y, line.height, baseLeft, availWidth, line.width);
  const nextY = fLine.pushBelowY !== undefined ? fLine.pushBelowY : y;
  const x = (fLine.pushBelowY !== undefined ? baseLeft : fLine.x) + (line.x - origX);
  return { positioned: { ...line, x, y: nextY }, nextY };
}

/** Computes horizontal band for a paragraph while advancing `y` past overlapping full-width floats. */
export function resolveParaFloatBand(
  cells: readonly Pick<LayoutCell, "floatRect">[],
  y: number,
  colLeft: number,
  colWidth: number,
): { x: number; width: number; y: number } {
  const f = resolveFloatTableBand(cells, y, 16, colLeft, colWidth);
  return { x: f.x, width: f.width, y: f.pushBelowY ?? y };
}

/** Re-checks if a single laid line collides vertically with a floating table and shifts/clips width. */
export function resolveLineFloatBand(
  cells: readonly Pick<LayoutCell, "floatRect">[],
  line: LayoutLine,
  y: number,
  colLeft: number,
  colWidth: number,
): { x: number; width: number; pushBelowY?: number } {
  return resolveFloatTableBand(cells, y, line.height, colLeft, colWidth);
}
