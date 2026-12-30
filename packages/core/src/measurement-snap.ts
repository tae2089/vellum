import type { MeasurementPoint } from "./measurement.js";
import { exactIntersectionKey } from "./measurement-intersection-key.js";

export type SnapTargetKind = "endpoint" | "midpoint" | "intersection";

export interface MeasurementSegment {
  a: MeasurementPoint;
  b: MeasurementPoint;
}

export interface SnapTarget {
  kind: SnapTargetKind;
  x: number;
  y: number;
  distance: number;
}

export interface SnapOptions {
  tolerancePx?: number;
  kinds?: readonly SnapTargetKind[];
}

const DEFAULT_KINDS: readonly SnapTargetKind[] = ["endpoint", "midpoint", "intersection"];
const KIND_PRIORITY: Record<SnapTargetKind, number> = {
  endpoint: 0,
  intersection: 1,
  midpoint: 2,
};
const MAX_INTERSECTIONS = 500;
const MAX_LOCAL_PAIR_CHECKS = (MAX_INTERSECTIONS * (MAX_INTERSECTIONS - 1)) / 2;
const EPS = 1e-9;

/** Returns the strict closed segment-segment intersection point, or `null` if disjoint/parallel. */
export function computeSegmentIntersection(
  s1: MeasurementSegment,
  s2: MeasurementSegment,
): MeasurementPoint | null {
  const dx1 = s1.b.x - s1.a.x;
  const dy1 = s1.b.y - s1.a.y;
  const dx2 = s2.b.x - s2.a.x;
  const dy2 = s2.b.y - s2.a.y;
  const len1Sq = dx1 * dx1 + dy1 * dy1;
  const len2Sq = dx2 * dx2 + dy2 * dy2;
  const scale = Math.sqrt(len1Sq * len2Sq);
  const denom = dx1 * dy2 - dy1 * dx2;
  // Scale-invariant parallelism check so micro-unit intersections resolve (#1353).
  if (!(scale > 0) || Math.abs(denom) <= scale * EPS) return null;
  const rx = s2.a.x - s1.a.x;
  const ry = s2.a.y - s1.a.y;
  const t = (rx * dy2 - ry * dx2) / denom;
  const u = (rx * dy1 - ry * dx1) / denom;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return { x: s1.a.x + t * dx1, y: s1.a.y + t * dy1 };
}

function pointKey(kind: SnapTargetKind, x: number, y: number): string {
  return `${kind}:${x}:${y}`;
}

function addUniqueTarget(
  out: Omit<SnapTarget, "distance">[],
  seen: Set<string>,
  kind: SnapTargetKind,
  x: number,
  y: number,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const key = pointKey(kind, x, y);
  if (seen.has(key)) return false;
  seen.add(key);
  out.push({ kind, x, y });
  return true;
}

function samePoint(a: MeasurementPoint, b: MeasurementPoint): boolean {
  return a.x === b.x && a.y === b.y;
}

function shareEndpoint(s1: MeasurementSegment, s2: MeasurementSegment): boolean {
  return (
    samePoint(s1.a, s2.a) || samePoint(s1.a, s2.b) || samePoint(s1.b, s2.a) || samePoint(s1.b, s2.b)
  );
}

function addUniqueIntersection(
  out: Omit<SnapTarget, "distance">[],
  seen: Set<string>,
  exactSeen: Set<string>,
  first: MeasurementSegment,
  second: MeasurementSegment,
): void {
  const point = computeSegmentIntersection(first, second);
  if (
    !point ||
    shareEndpoint(first, second) ||
    seen.has(pointKey("intersection", point.x, point.y))
  )
    return;
  const key = exactIntersectionKey(first, second);
  if (
    key !== null &&
    !exactSeen.has(key) &&
    addUniqueTarget(out, seen, "intersection", point.x, point.y)
  ) {
    // Only count genuinely distinct output intersections toward the cap (#872).
    exactSeen.add(key);
  }
}

function collectIntersections(
  segments: readonly MeasurementSegment[],
  out: Omit<SnapTarget, "distance">[],
  seen: Set<string>,
): void {
  const exactSeen = new Set<string>();
  for (let i = 0; i < segments.length && exactSeen.size < MAX_INTERSECTIONS; i++) {
    const s1 = segments[i];
    if (!s1) continue;
    for (let j = i + 1; j < segments.length && exactSeen.size < MAX_INTERSECTIONS; j++) {
      const s2 = segments[j];
      if (s2) addUniqueIntersection(out, seen, exactSeen, s1, s2);
    }
  }
}

/** Extracts candidate geometric snap targets (endpoints, midpoints, intersections) from segments. */
export function collectSnapTargets(
  segments: readonly MeasurementSegment[],
  kinds: readonly SnapTargetKind[] = DEFAULT_KINDS,
): Omit<SnapTarget, "distance">[] {
  const allowed = new Set(kinds);
  const out: Omit<SnapTarget, "distance">[] = [];
  const seen = new Set<string>();
  for (const s of segments) {
    if (allowed.has("endpoint")) {
      addUniqueTarget(out, seen, "endpoint", s.a.x, s.a.y);
      addUniqueTarget(out, seen, "endpoint", s.b.x, s.b.y);
    }
    if (allowed.has("midpoint")) {
      addUniqueTarget(out, seen, "midpoint", (s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2);
    }
  }
  if (allowed.has("intersection")) collectIntersections(segments, out, seen);
  return out;
}

function comparePoints(a: MeasurementPoint, b: MeasurementPoint): number {
  return a.x - b.x || a.y - b.y;
}

function segmentDistanceLowerBound(
  cursor: MeasurementPoint,
  a: MeasurementPoint,
  b: MeasurementPoint,
) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return Infinity;
  const ux = dx / length;
  const uy = dy / length;
  const ox = cursor.x - a.x;
  const oy = cursor.y - a.y;
  const along = Math.max(0, Math.min(length, ox * ux + oy * uy));
  // Match the scaled endpoint allowance in computeSegmentIntersection.
  return Math.max(0, Math.hypot(ox - along * ux, oy - along * uy) - length * EPS);
}

function nearbySegments(
  cursor: MeasurementPoint,
  segments: readonly MeasurementSegment[],
  tolerance: number,
) {
  const nearby: { segment: MeasurementSegment; lowerBound: number }[] = [];
  for (const candidate of segments) {
    if (!candidate) continue;
    const { a, b } = candidate;
    const segment = comparePoints(a, b) <= 0 ? { a, b } : { a: b, b: a };
    const lowerBound = segmentDistanceLowerBound(cursor, segment.a, segment.b);
    if (Number.isFinite(lowerBound) && lowerBound <= tolerance)
      nearby.push({ segment, lowerBound });
  }
  return nearby.sort(
    (a, b) =>
      a.lowerBound - b.lowerBound ||
      comparePoints(a.segment.a, b.segment.a) ||
      comparePoints(a.segment.b, b.segment.b),
  );
}

function findNearbyIntersection(
  cursor: MeasurementPoint,
  segments: readonly MeasurementSegment[],
  tolerance: number,
): SnapTarget | null {
  const nearby = nearbySegments(cursor, segments, tolerance);
  let best: SnapTarget | null = null;
  let checks = 0;
  for (let i = 1; i < nearby.length; i++) {
    // This is the larger lower bound of each pair in this row. Later rows
    // cannot improve a result closer than this bound.
    const { segment, lowerBound } = nearby[i];
    if (lowerBound > (best?.distance ?? tolerance)) break;
    for (let j = 0; j < i; j++) {
      if (checks++ >= MAX_LOCAL_PAIR_CHECKS) return best;
      const other = nearby[j].segment;
      const point = computeSegmentIntersection(other, segment);
      if (!point) continue;
      const distance = Math.hypot(point.x - cursor.x, point.y - cursor.y);
      if (
        distance <= tolerance &&
        distance < (best?.distance ?? Infinity) - EPS &&
        !shareEndpoint(other, segment)
      )
        best = { ...point, kind: "intersection", distance };
    }
  }
  return best;
}

/**
 * Snaps a cursor coordinate to the closest CAD geometric target within `tolerancePx`.
 * Ties within 1.5 px prefer `endpoint` > `intersection` > `midpoint`.
 */
export function snapPointToSegments(
  cursor: MeasurementPoint,
  segments: readonly MeasurementSegment[],
  options: SnapOptions = {},
): SnapTarget | null {
  const tolerance = options.tolerancePx ?? 12;
  if (!(tolerance > 0) || segments.length === 0) return null;
  const kinds = options.kinds ?? DEFAULT_KINDS;
  const targets = collectSnapTargets(
    segments,
    kinds.filter((kind) => kind !== "intersection"),
  );
  if (kinds.includes("intersection")) {
    const intersection = findNearbyIntersection(cursor, segments, tolerance);
    if (intersection) targets.push(intersection);
  }
  let best: SnapTarget | null = null;
  for (const t of targets) {
    const distance = Math.hypot(t.x - cursor.x, t.y - cursor.y);
    if (distance > tolerance) continue;
    if (!best) {
      best = { ...t, distance };
      continue;
    }
    const diff = distance - best.distance;
    // Compare same-kind candidates strictly by distance; apply 1.5px priority bias across kinds (#871).
    const better =
      t.kind === best.kind
        ? distance < best.distance - 1e-9
        : diff < -1.5 ||
          (Math.abs(diff) <= 1.5 && KIND_PRIORITY[t.kind] < KIND_PRIORITY[best.kind]);
    if (better) best = { ...t, distance };
  }
  return best;
}
