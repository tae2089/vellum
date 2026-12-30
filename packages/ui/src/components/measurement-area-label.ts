import type { MeasurementPoint } from "@vellum-sdk/core";

interface Size {
  width: number;
  height: number;
}

interface EdgeBand {
  left: number;
  right: number;
  winding: number;
}

interface Span {
  x: number;
  width: number;
}

interface AreaLabelPlacement {
  center: MeasurementPoint;
  leaderFrom?: MeasurementPoint;
}

function midpoint(a: number, b: number): number {
  return a / 2 + b / 2;
}

/** Removes the intermediate vertices of each straight edge, including a duplicated closing point. */
function ringCorners(points: readonly MeasurementPoint[]): MeasurementPoint[] {
  const distinct = points.filter((point, index) => {
    const previous = points[(index + points.length - 1) % points.length];
    return point.x !== previous.x || point.y !== previous.y;
  });
  return distinct.filter((point, index) => {
    const previous = distinct[(index + distinct.length - 1) % distinct.length];
    const next = distinct[(index + 1) % distinct.length];
    const ax = point.x - previous.x;
    const ay = point.y - previous.y;
    const bx = next.x - point.x;
    const by = next.y - point.y;
    return ax * by !== ay * bx || ax * bx + ay * by < 0;
  });
}

function getBounds(points: readonly MeasurementPoint[]) {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { left, right, top, bottom };
}

function projectEdge(
  a: MeasurementPoint,
  b: MeasurementPoint,
  y: number,
  halfHeight: number,
): EdgeBand | undefined {
  const top = y - halfHeight;
  const bottom = y + halfHeight;
  const [lo, hi] = a.y <= b.y ? [a, b] : [b, a];
  if (hi.y < top || lo.y > bottom) return undefined;
  if (lo.y === hi.y) {
    return { left: Math.min(lo.x, hi.x), right: Math.max(lo.x, hi.x), winding: 0 };
  }
  const xAt = (ordinate: number) => lo.x + ((ordinate - lo.y) / (hi.y - lo.y)) * (hi.x - lo.x);
  const x1 = xAt(Math.max(top, lo.y));
  const x2 = xAt(Math.min(bottom, hi.y));
  const winding = a.y < b.y ? 1 : -1;
  return {
    left: Math.min(x1, x2),
    right: Math.max(x1, x2),
    winding: lo.y <= y && y < hi.y ? winding : 0,
  };
}

function widestInteriorSpan(
  ring: readonly MeasurementPoint[],
  y: number,
  halfHeight: number,
  viewWidth = Infinity,
): Span | undefined {
  const bands: EdgeBand[] = [];
  for (let i = 0; i < ring.length; i++) {
    const band = projectEdge(ring[i], ring[(i + 1) % ring.length], y, halfHeight);
    if (band) bands.push(band);
  }

  // Project the edges onto x over the glyph's full height. A gap between the
  // projections is in the SVG polygon's nonzero fill if its winding is nonzero.
  // The full glyph box then clears the edges, including a notch between its corners.
  bands.sort((a, b) => a.left - b.left);
  let winding = 0;
  let right = -Infinity;
  let best: Span | undefined;
  for (const band of bands) {
    const leftEdge = Math.max(0, right);
    const rightEdge = Math.min(viewWidth, band.left);
    const width = rightEdge - leftEdge;
    if (winding !== 0 && width > (best?.width ?? 0)) {
      best = { x: midpoint(leftEdge, rightEdge), width };
    }
    right = Math.max(right, band.right);
    winding += band.winding;
  }
  return best;
}

function placeCallout(
  origin: MeasurementPoint,
  bounds: ReturnType<typeof getBounds>,
  label: Size,
  view: Size,
): AreaLabelPlacement {
  const clamp = (value: number, halfExtent: number, dimension: number) =>
    halfExtent * 2 > dimension
      ? dimension / 2
      : Math.min(dimension - halfExtent, Math.max(halfExtent, value));
  const halfWidth = label.width / 2;
  const halfHeight = label.height / 2;
  const gap = halfHeight;
  const alignedX = clamp(origin.x, halfWidth, view.width);
  const alignedY = clamp(origin.y, halfHeight, view.height);
  const outside = [
    { x: alignedX, y: bounds.top - halfHeight - gap },
    { x: alignedX, y: bounds.bottom + halfHeight + gap },
    { x: bounds.left - halfWidth - gap, y: alignedY },
    { x: bounds.right + halfWidth + gap, y: alignedY },
  ];
  outside.sort(
    (a, b) =>
      Math.hypot(a.x - origin.x, a.y - origin.y) - Math.hypot(b.x - origin.x, b.y - origin.y),
  );
  const preferred = outside.find(
    ({ x, y }) =>
      x >= halfWidth &&
      x <= view.width - halfWidth &&
      y >= halfHeight &&
      y <= view.height - halfHeight,
  );
  const center = preferred ?? {
    x: clamp(outside[0].x, halfWidth, view.width),
    y: clamp(outside[0].y, halfHeight, view.height),
  };
  return { center, leaderFrom: origin };
}

export function findAreaLabelPlacement(
  points: readonly MeasurementPoint[],
  label: Size,
  view: Size,
): AreaLabelPlacement | undefined {
  if (!points.length || points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) {
    return undefined;
  }
  const bounds = getBounds(points);
  const middle = { x: midpoint(bounds.left, bounds.right), y: midpoint(bounds.top, bounds.bottom) };
  const ring = ringCorners(points);
  const levels = [...new Set(ring.map(({ y }) => y))].sort((a, b) => a - b);
  const rows = levels.slice(1).map((y, index) => midpoint(y, levels[index]));
  rows.sort((a, b) => Math.abs(a - middle.y) - Math.abs(b - middle.y) || a - b);

  const halfHeight = label.height / 2;
  const labelFitsBounds =
    label.width <= bounds.right - bounds.left && label.height <= bounds.bottom - bounds.top;
  const fitsViewportRow = (y: number) => y >= halfHeight && y <= view.height - halfHeight;
  let anchor: MeasurementPoint | undefined;
  // Prefer rows nearest the vertical middle. Each row bisects an interval
  // between true corners, so subdividing or reversing the ring preserves it.
  for (const y of rows) {
    if (!anchor) {
      const interior = widestInteriorSpan(ring, y, 0);
      if (interior) anchor = { x: interior.x, y };
    }
    if (!labelFitsBounds && anchor) break;
    if (!fitsViewportRow(y)) continue;
    const clear = widestInteriorSpan(ring, y, halfHeight, view.width);
    if (clear && clear.width >= label.width) {
      return { center: { x: clear.x, y } };
    }
  }

  return placeCallout(anchor ?? middle, bounds, label, view);
}

export function placeAreaMeasurementLabel(
  group: SVGGElement,
  points: readonly MeasurementPoint[],
  view: Size,
): void {
  const leader = group.querySelector("line");
  const label = group.querySelector("text");
  if (!label || !leader) return;
  const box = label.getBBox();
  const stroke = Number.parseFloat(getComputedStyle(label).strokeWidth) || 0;
  const placement = findAreaLabelPlacement(
    points,
    { width: box.width + stroke, height: box.height + stroke },
    view,
  );
  if (!placement) {
    label.removeAttribute("transform");
    leader.setAttribute("visibility", "hidden");
    return;
  }

  const { center, leaderFrom } = placement;
  label.setAttribute(
    "transform",
    `translate(${center.x - box.x - box.width / 2}, ${center.y - box.y - box.height / 2})`,
  );
  if (leaderFrom) {
    leader.setAttribute("x1", String(leaderFrom.x));
    leader.setAttribute("y1", String(leaderFrom.y));
    const dx = leaderFrom.x - center.x;
    const dy = leaderFrom.y - center.y;
    const fraction =
      1 /
      Math.max(
        1,
        (2 * Math.abs(dx)) / (box.width + stroke),
        (2 * Math.abs(dy)) / (box.height + stroke),
      );
    leader.setAttribute("x2", String(center.x + dx * fraction));
    leader.setAttribute("y2", String(center.y + dy * fraction));
  }
  leader.setAttribute("visibility", leaderFrom ? "visible" : "hidden");
}
