import type { MeasurementSegment } from "../measurement-snap.js";
import { buildEntityMeta } from "./dxf-entity-build.js";
import type { DxfEntity, DxfPoint } from "./dxf-parser.js";
import { type DxfCursor, type EntityFields, nextDxfPair } from "./dxf-scanner.js";

/** Maximum control points accepted for a single DXF `SPLINE` entity (#1291). */
export const MAX_DXF_SPLINE_CONTROL_POINTS = 2_048;
/** Maximum knots accepted for a single DXF `SPLINE` entity (#1291). */
export const MAX_DXF_SPLINE_KNOTS = 2_056;
/** Maximum fit points accepted for a single DXF `SPLINE` entity (#1291). */
export const MAX_DXF_SPLINE_FIT_POINTS = 2_048;
/** Maximum tessellated samples generated for a single DXF `SPLINE` entity (#1291). */
export const MAX_DXF_SPLINE_SAMPLES = 4_096;

function findKnotSpan(degree: number, n: number, t: number, knots: readonly number[]): number {
  if (t >= (knots[n + 1] ?? Number.POSITIVE_INFINITY)) return n;
  if (t <= (knots[degree] ?? Number.NEGATIVE_INFINITY)) return degree;
  let low = degree;
  let high = n;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (t < (knots[mid] ?? Number.NEGATIVE_INFINITY)) high = mid - 1;
    else if (t >= (knots[mid + 1] ?? Number.POSITIVE_INFINITY)) low = mid + 1;
    else return mid;
  }
  return Math.max(degree, Math.min(n, low));
}

function evalDeBoor(
  degree: number,
  t: number,
  control: readonly DxfPoint[],
  knots: readonly number[],
): DxfPoint {
  const n = control.length - 1;
  const span = findKnotSpan(degree, n, t, knots);
  const d: DxfPoint[] = [];
  for (let j = 0; j <= degree; j++) {
    const pt = control[span - degree + j];
    d.push({ x: pt?.x ?? 0, y: pt?.y ?? 0 });
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const kLeft = knots[j + span - degree] ?? 0;
      const kRight = knots[j + 1 + span - r] ?? 1;
      const denom = kRight - kLeft;
      const alpha = Math.abs(denom) > 1e-9 ? (t - kLeft) / denom : 0;
      const prev = d[j - 1] ?? { x: 0, y: 0 };
      const curr = d[j] ?? { x: 0, y: 0 };
      d[j] = { x: (1 - alpha) * prev.x + alpha * curr.x, y: (1 - alpha) * prev.y + alpha * curr.y };
    }
  }
  return d[degree] ?? { x: 0, y: 0 };
}

function sampleCatmullRom(pts: readonly DxfPoint[], segmentsPerSpan = 8): DxfPoint[] {
  if (pts.length < 3) return [...pts];
  const out: DxfPoint[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)] ?? pts[i] ?? { x: 0, y: 0 };
    const p1 = pts[i] ?? { x: 0, y: 0 };
    const p2 = pts[i + 1] ?? p1;
    const p3 = pts[Math.min(pts.length - 1, i + 2)] ?? p2;
    for (let s = 0; s < segmentsPerSpan; s++) {
      const t = s / segmentsPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      out.push({ x, y });
    }
  }
  const last = pts[pts.length - 1];
  if (last) out.push(last);
  return out;
}

interface SplineScan {
  degree: number;
  flags: number;
  knots: number[];
  control: DxfPoint[];
  fit: DxfPoint[];
  px: number | null;
  fx: number | null;
  controlCapped: boolean;
  knotsCapped: boolean;
  fitCapped: boolean;
}

function applySplineCode(s: SplineScan, code: number, v: number): void {
  if (code === 70) s.flags = Math.trunc(v);
  else if (code === 71) s.degree = Math.max(1, Math.min(5, Math.trunc(v)));
  else if (code === 40) {
    if (s.knots.length < MAX_DXF_SPLINE_KNOTS) s.knots.push(v);
    else s.knotsCapped = true;
  } else if (code === 10) s.px = v;
  else if (code === 20 && s.px !== null) {
    if (s.control.length < MAX_DXF_SPLINE_CONTROL_POINTS) s.control.push({ x: s.px, y: v });
    else s.controlCapped = true;
    s.px = null;
  } else if (code === 11) s.fx = v;
  else if (code === 21 && s.fx !== null) {
    if (s.fit.length < MAX_DXF_SPLINE_FIT_POINTS) s.fit.push({ x: s.fx, y: v });
    else s.fitCapped = true;
    s.fx = null;
  }
}

function tessellateSpline(s: SplineScan, warningsOut?: string[]): DxfPoint[] {
  const validBspline =
    s.control.length > s.degree && s.knots.length >= s.control.length + s.degree + 1;
  if (!validBspline) {
    if (s.fit.length < 2) return s.control;
    const segs = Math.max(1, Math.min(8, Math.floor(MAX_DXF_SPLINE_SAMPLES / (s.fit.length - 1))));
    return sampleCatmullRom(s.fit, segs);
  }
  const tMin = s.knots[s.degree] ?? 0;
  const tMax = s.knots[s.control.length] ?? 1;
  const rawSteps = Math.max(16, s.control.length * 8);
  const steps = Math.min(rawSteps, MAX_DXF_SPLINE_SAMPLES);
  if (rawSteps > MAX_DXF_SPLINE_SAMPLES && warningsOut) {
    warningsOut.push(`DXF SPLINE curve samples capped at ${MAX_DXF_SPLINE_SAMPLES}.`);
  }
  const points: DxfPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = tMin + ((tMax - tMin) * i) / steps;
    points.push(evalDeBoor(s.degree, i === steps ? tMax - 1e-9 : t, s.control, s.knots));
  }
  return points;
}

function applyCommonMetaCode(header: EntityFields, code: number, raw: string): boolean {
  if (code === 8 && !header.layer) {
    header.layer = raw.trim();
    return true;
  }
  if (code === 62) {
    const c = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(c)) {
      header.colorIndex = c;
      header.hasColor = true;
    }
    return true;
  }
  if (code === 60) {
    header.isInvisible = Number.parseInt(raw.trim(), 10) !== 0;
    return true;
  }
  if (code === 67) {
    header.inPaperSpace = Number.parseInt(raw.trim(), 10) !== 0;
    return true;
  }
  return false;
}

/** Reads a DXF `SPLINE` entity and tessellates it into a smooth `lwpolyline` (#735, #1291). */
export function readSplineEntity(
  cursor: DxfCursor,
  header: EntityFields,
  warningsOut?: string[],
): DxfEntity[] {
  const s: SplineScan = {
    degree: 3,
    flags: header.flags,
    knots: [],
    control: [],
    fit: [],
    px: null,
    fx: null,
    controlCapped: false,
    knotsCapped: false,
    fitCapped: false,
  };
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
    if (applyCommonMetaCode(header, cursor.code, cursor.value)) continue;
    const v = Number.parseFloat(cursor.value);
    if (Number.isFinite(v)) applySplineCode(s, cursor.code, v);
  }
  if (s.controlCapped && warningsOut) {
    warningsOut.push(`DXF SPLINE control points capped at ${MAX_DXF_SPLINE_CONTROL_POINTS}.`);
  }
  if (s.knotsCapped && warningsOut) {
    warningsOut.push(`DXF SPLINE knots capped at ${MAX_DXF_SPLINE_KNOTS}.`);
  }
  if (s.fitCapped && warningsOut) {
    warningsOut.push(`DXF SPLINE fit points capped at ${MAX_DXF_SPLINE_FIT_POINTS}.`);
  }
  const points = tessellateSpline(s, warningsOut);
  if (points.length < 2) return [];
  return [{ kind: "lwpolyline", points, closed: (s.flags & 1) === 1, ...buildEntityMeta(header) }];
}

/** Reads a DXF `LEADER` entity into a polyline plus an optional arrowhead (#735). */
export function readLeaderEntity(cursor: DxfCursor, header: EntityFields): DxfEntity[] {
  const points: DxfPoint[] = [];
  let hasArrow = true;
  let px: number | null = null;
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
    if (applyCommonMetaCode(header, cursor.code, cursor.value)) continue;
    const v = Number.parseFloat(cursor.value);
    if (!Number.isFinite(v)) continue;
    if (cursor.code === 71) hasArrow = Math.trunc(v) !== 0;
    else if (cursor.code === 10) px = v;
    else if (cursor.code === 20 && px !== null) {
      points.push({ x: px, y: v });
      px = null;
    }
  }
  if (points.length < 2) return [];
  const meta = buildEntityMeta(header);
  const out: DxfEntity[] = [{ kind: "lwpolyline", points, closed: false, ...meta }];
  if (hasArrow && points[0] && points[1]) {
    const tip = points[0];
    const next = points[1];
    const segLen = Math.hypot(next.x - tip.x, next.y - tip.y);
    const arrowLen = Math.min(Math.max(segLen * 0.14, 1.5), 14);
    const angle = Math.atan2(next.y - tip.y, next.x - tip.x);
    const spread = Math.PI / 7;
    out.push(
      {
        kind: "line",
        x1: tip.x,
        y1: tip.y,
        x2: tip.x + Math.cos(angle + spread) * arrowLen,
        y2: tip.y + Math.sin(angle + spread) * arrowLen,
        ...meta,
      },
      {
        kind: "line",
        x1: tip.x,
        y1: tip.y,
        x2: tip.x + Math.cos(angle - spread) * arrowLen,
        y2: tip.y + Math.sin(angle - spread) * arrowLen,
        ...meta,
      },
    );
  }
  return out;
}

export { readHatchEntity } from "./dxf-hatch.js";

function appendPolylineSegments(
  points: readonly DxfPoint[],
  closed: boolean,
  out: MeasurementSegment[],
): void {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a && b) out.push({ a, b });
  }
  if (closed && points.length >= 3) {
    const last = points[points.length - 1];
    const first = points[0];
    if (last && first) out.push({ a: last, b: first });
  }
}

/** Extracts line segments from parsed DXF entities for geometric CAD snapping (#735). */
export function extractDxfSnapSegments(entities: readonly DxfEntity[]): MeasurementSegment[] {
  const out: MeasurementSegment[] = [];
  for (const e of entities) {
    if (e.kind === "line") {
      out.push({ a: { x: e.x1, y: e.y1 }, b: { x: e.x2, y: e.y2 } });
    } else if (e.kind === "lwpolyline" && e.points.length >= 2) {
      appendPolylineSegments(e.points, e.closed, out);
    }
  }
  return out;
}
