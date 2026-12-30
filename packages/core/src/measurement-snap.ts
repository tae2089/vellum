import type { MeasurementPoint } from "./measurement.js";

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
  /** CSS pixels per coordinate unit. Defaults to 1 for callers using screen coordinates. */
  pixelsPerUnit?: number;
  kinds?: readonly SnapTargetKind[];
}

const DEFAULT_KINDS: readonly SnapTargetKind[] = ["endpoint", "midpoint", "intersection"];
const KIND_PRIORITY: Record<SnapTargetKind, number> = {
  endpoint: 0,
  intersection: 1,
  midpoint: 2,
};
const MAX_INTERSECTIONS = 500;
const EPS = 1e-9;

function crossFromLine(point: MeasurementPoint, origin: MeasurementPoint, dx: number, dy: number) {
  return (point.x - origin.x) * dy - (point.y - origin.y) * dx;
}

function straddlesLine(start: number, end: number): boolean {
  return (start <= 0 && end >= 0) || (start >= 0 && end <= 0);
}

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
  // Test both endpoints directly so the parallelism tolerance cannot extend the segments.
  const firstStart = crossFromLine(s1.a, s2.a, dx2, dy2);
  const firstEnd = crossFromLine(s1.b, s2.a, dx2, dy2);
  const secondStart = crossFromLine(s2.a, s1.a, dx1, dy1);
  const secondEnd = crossFromLine(s2.b, s1.a, dx1, dy1);
  if (!straddlesLine(firstStart, firstEnd) || !straddlesLine(secondStart, secondEnd)) return null;
  if (firstStart === 0) return { ...s1.a };
  if (firstEnd === 0) return { ...s1.b };
  if (secondStart === 0) return { ...s2.a };
  if (secondEnd === 0) return { ...s2.b };
  const t = Math.max(0, Math.min(1, -firstStart / denom));
  return { x: s1.a.x + t * dx1, y: s1.a.y + t * dy1 };
}

function pointKey(kind: SnapTargetKind, x: number, y: number): string {
  return `${kind}:${Math.round(x * 1000)}:${Math.round(y * 1000)}`;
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

function isSharedEndpoint(
  pt: MeasurementPoint,
  s1: MeasurementSegment,
  s2: MeasurementSegment,
): boolean {
  const on1 =
    Math.hypot(pt.x - s1.a.x, pt.y - s1.a.y) < 1e-4 ||
    Math.hypot(pt.x - s1.b.x, pt.y - s1.b.y) < 1e-4;
  const on2 =
    Math.hypot(pt.x - s2.a.x, pt.y - s2.a.y) < 1e-4 ||
    Math.hypot(pt.x - s2.b.x, pt.y - s2.b.y) < 1e-4;
  return on1 && on2;
}

function collectIntersections(
  segments: readonly MeasurementSegment[],
  out: Omit<SnapTarget, "distance">[],
  seen: Set<string>,
): void {
  let found = 0;
  for (let i = 0; i < segments.length && found < MAX_INTERSECTIONS; i++) {
    const s1 = segments[i];
    if (!s1) continue;
    for (let j = i + 1; j < segments.length && found < MAX_INTERSECTIONS; j++) {
      const s2 = segments[j];
      if (!s2) continue;
      const pt = computeSegmentIntersection(s1, s2);
      if (!pt || isSharedEndpoint(pt, s1, s2)) continue;
      // Only count newly inserted unique intersections toward the cap (#872).
      if (addUniqueTarget(out, seen, "intersection", pt.x, pt.y)) {
        found += 1;
      }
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

/**
 * Snaps a cursor coordinate to the closest CAD geometric target within `tolerancePx`.
 * Ties within 1.5 px prefer `endpoint` > `intersection` > `midpoint`.
 * The returned coordinates and distance use the input coordinate system.
 */
export function snapPointToSegments(
  cursor: MeasurementPoint,
  segments: readonly MeasurementSegment[],
  options: SnapOptions = {},
): SnapTarget | null {
  const tolerance = options.tolerancePx ?? 12;
  const scale = options.pixelsPerUnit ?? 1;
  if (!(tolerance > 0 && scale > 0 && Number.isFinite(scale)) || segments.length === 0) return null;
  const targets = collectSnapTargets(segments, options.kinds ?? DEFAULT_KINDS);
  let best: SnapTarget | null = null;
  for (const t of targets) {
    const distance = Math.hypot(t.x - cursor.x, t.y - cursor.y);
    if (distance * scale > tolerance) continue;
    if (!best) {
      best = { ...t, distance };
      continue;
    }
    const diffPx = (distance - best.distance) * scale;
    // Compare same-kind candidates strictly by distance; apply 1.5px priority bias across kinds (#871).
    const better =
      t.kind === best.kind
        ? distance < best.distance - 1e-9
        : diffPx < -1.5 ||
          (Math.abs(diffPx) <= 1.5 && KIND_PRIORITY[t.kind] < KIND_PRIORITY[best.kind]);
    if (better) best = { ...t, distance };
  }
  return best;
}
