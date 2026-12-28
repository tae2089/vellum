import type { DocxLayoutPage, LayoutCell, LayoutLine } from "./docx-layout-types.js";
import type { DocxTableFloatProps } from "./docx-types.js";

export interface FloatTableRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type FloatSource = readonly LayoutCell[] | Pick<DocxLayoutPage, "cells" | "frameRects">;

const MIN_WRAP_WIDTH_PT = 60;

/**
 * Left edge of a floating table. `tblpXSpec` aligns it in the margins, or on the
 * page taking the margins as equal; inside and outside read as left and right, the other
 * way round on the even pages of a mirrored document (#3448).
 */
export function floatOriginX(
  floating: DocxTableFloatProps,
  area: { startX: number; contentWidth: number; mirroredPage?: () => boolean },
  tableWidth: number,
): number {
  const onPage = floating.horzAnchor === "page";
  const left = onPage ? 0 : area.startX;
  const { xSpec } = floating;
  if (!xSpec) return left + floating.xPt;
  const width = onPage ? area.startX * 2 + area.contentWidth : area.contentWidth;
  const far = area.mirroredPage?.() ? "inside" : "outside";
  const share = xSpec === "center" ? 0.5 : xSpec === "right" || xSpec === far ? 1 : 0;
  return left + Math.max(0, width - tableWidth) * share;
}

/**
 * Top of a floating table. `tblpYSpec` aligns it in the margins, or on the page
 * taking the margins as equal; next to text it has no meaning (#2704).
 */
export function floatOriginY(
  floating: DocxTableFloatProps,
  area: { marginTop: number; bottomLimit: number; getY: () => number },
  tableHeight: number,
): number {
  const onText = floating.vertAnchor === "text";
  const top = floating.vertAnchor === "page" ? 0 : onText ? area.getY() : area.marginTop;
  const { ySpec } = floating;
  if (!ySpec || onText) return top + floating.yPt;
  const height =
    floating.vertAnchor === "page"
      ? area.bottomLimit + area.marginTop
      : area.bottomLimit - area.marginTop;
  const share = ySpec === "center" ? 0.5 : ySpec === "bottom" || ySpec === "outside" ? 1 : 0;
  return top + Math.max(0, height - tableHeight) * share;
}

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

type Box = { x: number; width: number; height: number };

const covers = (rect: FloatTableRect, box: Box, x: number, y: number) =>
  !(x + box.width <= rect.x || x >= rect.x + rect.width) &&
  !(y + box.height <= rect.y || y >= rect.y + rect.height);

/** A place right or left of `rect` at `y`, inside the margins and clear of everything. */
function besideRect(
  rect: FloatTableRect,
  table: Box,
  y: number,
  taken: readonly FloatTableRect[],
  area: { startX: number; contentWidth: number },
): number | undefined {
  // The same distance from text a floating table keeps by default.
  const gap = 6;
  return [rect.x + rect.width + gap, rect.x - gap - table.width].find(
    (x) =>
      x >= area.startX &&
      x + table.width <= area.startX + area.contentWidth &&
      !taken.some((other) => covers(other, table, x, y)),
  );
}

/**
 * Where a table that may not overlap stands: beside what is in its way when there is room
 * (#3415), else at the first top at or below `y` that covers none of the taken areas (#2894).
 */
export function clearOfFloats(
  y: number,
  table: Box,
  taken: readonly FloatTableRect[],
  area: { startX: number; contentWidth: number },
): { x: number; y: number } {
  let top = y;
  for (const rect of [...taken].sort((a, b) => a.y - b.y)) {
    if (!covers(rect, table, table.x, top)) continue;
    const x = besideRect(rect, table, top, taken, area);
    if (x !== undefined) return { x, y: top };
    top = rect.y + rect.height;
  }
  return { x: table.x, y: top };
}

/** Collect all text wrap regions on the current page, including paragraph frames. */
export function collectFloatRectsFromCells(source: FloatSource): FloatTableRect[] {
  const cells = "cells" in source ? source.cells : source;
  const rects: FloatTableRect[] =
    "frameRects" in source && source.frameRects ? [...source.frameRects] : [];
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
  cells: FloatSource,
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
  cells: FloatSource,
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
  cells: FloatSource,
  y: number,
  colLeft: number,
  colWidth: number,
): { x: number; width: number; y: number } {
  const f = resolveFloatTableBand(cells, y, 16, colLeft, colWidth);
  return { x: f.x, width: f.width, y: f.pushBelowY ?? y };
}

/** Re-checks if a single laid line collides vertically with a floating table and shifts/clips width. */
export function resolveLineFloatBand(
  cells: FloatSource,
  line: LayoutLine,
  y: number,
  colLeft: number,
  colWidth: number,
): { x: number; width: number; pushBelowY?: number } {
  return resolveFloatTableBand(cells, y, line.height, colLeft, colWidth);
}
