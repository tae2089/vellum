import type { MeasurementPoint } from "./measurement.js";

export interface AngleMeasurementResult {
  degrees: number;
  radians: number;
  reflexDegrees: number;
}

export interface ArcRadiusResult {
  radius: number;
  diameter: number;
  center: MeasurementPoint;
  arcLength: number;
  sweepDegrees: number;
}

/** Measures the interior angle at `vertex` formed by rays `vertex -> rayA` and `vertex -> rayB`. */
export function measureAngleDeg(
  vertex: MeasurementPoint,
  rayA: MeasurementPoint,
  rayB: MeasurementPoint,
): AngleMeasurementResult {
  const ax = rayA.x - vertex.x;
  const ay = rayA.y - vertex.y;
  const bx = rayB.x - vertex.x;
  const by = rayB.y - vertex.y;
  const denom = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (denom < 1e-12) return { degrees: 0, radians: 0, reflexDegrees: 360 };
  const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / denom));
  const radians = Math.acos(cos);
  const degrees = (radians * 180) / Math.PI;
  return { degrees, radians, reflexDegrees: 360 - degrees };
}

/**
 * Computes the unique circumcircle passing through three non-collinear points,
 * returning radius, diameter, center, swept degrees, and arc length (or `null` if collinear).
 */
export function measureArcRadius(
  p1: MeasurementPoint,
  p2: MeasurementPoint,
  p3: MeasurementPoint,
): ArcRadiusResult | null {
  const d = 2 * (p1.x * (p2.y - p3.y) + p2.x * (p3.y - p1.y) + p3.x * (p1.y - p2.y));
  if (Math.abs(d) < 1e-9) return null;

  const p1Sq = p1.x * p1.x + p1.y * p1.y;
  const p2Sq = p2.x * p2.x + p2.y * p2.y;
  const p3Sq = p3.x * p3.x + p3.y * p3.y;

  const cx = (p1Sq * (p2.y - p3.y) + p2Sq * (p3.y - p1.y) + p3Sq * (p1.y - p2.y)) / d;
  const cy = (p1Sq * (p3.x - p2.x) + p2Sq * (p1.x - p3.x) + p3Sq * (p2.x - p1.x)) / d;
  const radius = Math.hypot(p1.x - cx, p1.y - cy);

  const a1 = Math.atan2(p1.y - cy, p1.x - cx);
  const a2 = Math.atan2(p2.y - cy, p2.x - cx);
  const a3 = Math.atan2(p3.y - cy, p3.x - cx);
  const norm = (a: number): number => (a + Math.PI * 2) % (Math.PI * 2);
  const ccw12 = norm(a2 - a1);
  const ccw13 = norm(a3 - a1);
  const sweepRad = ccw12 <= ccw13 ? ccw13 : Math.PI * 2 - ccw13;
  return {
    radius,
    diameter: radius * 2,
    center: { x: cx, y: cy },
    arcLength: radius * sweepRad,
    sweepDegrees: (sweepRad * 180) / Math.PI,
  };
}
