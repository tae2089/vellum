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
  const lenA = Math.hypot(ax, ay);
  const lenB = Math.hypot(bx, by);
  if (!(lenA > 0 && lenB > 0) || !Number.isFinite(lenA) || !Number.isFinite(lenB)) {
    return { degrees: 0, radians: 0, reflexDegrees: 360 };
  }
  const ux = ax / lenA;
  const uy = ay / lenA;
  const vx = bx / lenB;
  const vy = by / lenB;
  const cross = ux * vy - uy * vx;
  const dot = ux * vx + uy * vy;
  const radians = Math.atan2(Math.abs(cross), dot);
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
  // Use a consistent origin and the longest of all three sides for the circle calculation.
  // The input order is kept below when selecting the swept arc.
  const [origin, second, third] = ([p1, p2, p3] as const)
    .slice()
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (!origin || !second || !third) return null;
  const ux = second.x - origin.x;
  const uy = second.y - origin.y;
  const vx = third.x - origin.x;
  const vy = third.y - origin.y;
  const wx = third.x - second.x;
  const wy = third.y - second.y;
  const uSq = ux * ux + uy * uy;
  const vSq = vx * vx + vy * vy;
  const scaleSq = Math.max(uSq, vSq, wx * wx + wy * wy);
  const d = 2 * (ux * vy - uy * vx);
  // Scale-invariant collinearity check so micro-unit drawings still resolve circumcircles (#1353).
  if (!(scaleSq > 0) || Math.abs(d) <= scaleSq * 1e-9) return null;
  const ocx = (vy * uSq - uy * vSq) / d;
  const ocy = (ux * vSq - vx * uSq) / d;
  const cx = origin.x + ocx;
  const cy = origin.y + ocy;
  const radius = Math.hypot(ocx, ocy);

  const angle = (point: MeasurementPoint): number =>
    Math.atan2(point.y - origin.y - ocy, point.x - origin.x - ocx);
  const a1 = angle(p1);
  const a2 = angle(p2);
  const a3 = angle(p3);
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

export * from "./measurement-scale.js";
export * from "./measurement-share.js";
