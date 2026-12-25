import type { MeasurementSegment } from "../measurement-snap.js";
import { buildEntityMeta } from "./dxf-entity-build.js";
import type { DxfEntity, DxfPoint } from "./dxf-parser.js";
import { type DxfCursor, type EntityFields, nextDxfPair } from "./dxf-scanner.js";

function evalDeBoor(
  degree: number,
  t: number,
  control: readonly DxfPoint[],
  knots: readonly number[],
): DxfPoint {
  const n = control.length - 1;
  let span = degree;
  while (span < n && (knots[span + 1] ?? Number.POSITIVE_INFINITY) <= t) span += 1;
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
}

function applySplineCode(s: SplineScan, code: number, v: number): void {
  if (code === 70) s.flags = Math.trunc(v);
  else if (code === 71) s.degree = Math.max(1, Math.min(5, Math.trunc(v)));
  else if (code === 40) s.knots.push(v);
  else if (code === 10) s.px = v;
  else if (code === 20 && s.px !== null) {
    s.control.push({ x: s.px, y: v });
    s.px = null;
  } else if (code === 11) s.fx = v;
  else if (code === 21 && s.fx !== null) {
    s.fit.push({ x: s.fx, y: v });
    s.fx = null;
  }
}

function tessellateSpline(s: SplineScan): DxfPoint[] {
  const validBspline =
    s.control.length > s.degree && s.knots.length >= s.control.length + s.degree + 1;
  if (!validBspline) return s.fit.length >= 2 ? sampleCatmullRom(s.fit) : s.control;
  const tMin = s.knots[s.degree] ?? 0;
  const tMax = s.knots[s.control.length] ?? 1;
  const steps = Math.max(16, s.control.length * 8);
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
  return false;
}

/** Reads a DXF `SPLINE` entity and tessellates it into a smooth `lwpolyline` (#735). */
export function readSplineEntity(cursor: DxfCursor, header: EntityFields): DxfEntity[] {
  const s: SplineScan = {
    degree: 3,
    flags: header.flags,
    knots: [],
    control: [],
    fit: [],
    px: null,
    fx: null,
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
  const points = tessellateSpline(s);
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

function scanlineIntersectionsX(rot: readonly DxfPoint[], y: number): number[] {
  const xs: number[] = [];
  for (let i = 0; i < rot.length; i++) {
    const a = rot[i];
    const b = rot[(i + 1) % rot.length];
    if (!a || !b || a.y === b.y) continue;
    if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
      xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
  }
  xs.sort((u, v) => u - v);
  return xs;
}

function rotatedBounds(rot: readonly DxfPoint[]) {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const p of rot) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, maxX, minY, maxY };
}

function buildHatchFillLines(
  loop: readonly DxfPoint[],
  angleDeg: number,
  spacing: number,
  meta: { layer?: string; colorIndex?: number },
): DxfEntity[] {
  if (loop.length < 3) return [];
  const rad = (-angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rot = loop.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
  const b = rotatedBounds(rot);
  const step = Math.max(spacing, Math.max(b.maxX - b.minX, b.maxY - b.minY, 1) / 24);
  const out: DxfEntity[] = [];
  const ic = Math.cos(-rad);
  const is = Math.sin(-rad);
  for (let y = b.minY + step * 0.5; y < b.maxY && out.length < 64; y += step) {
    const xs = scanlineIntersectionsX(rot, y);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x1 = xs[k] ?? 0;
      const x2 = xs[k + 1] ?? 0;
      out.push({
        kind: "line",
        x1: x1 * ic - y * is,
        y1: x1 * is + y * ic,
        x2: x2 * ic - y * is,
        y2: x2 * is + y * ic,
        ...meta,
      });
    }
  }
  return out;
}

interface HatchScan {
  loops: DxfPoint[][];
  current: DxfPoint[];
  angleDeg: number;
  scale: number;
  px: number | null;
}

function flushHatchLoop(state: HatchScan): void {
  if (state.current.length >= 2) state.loops.push(state.current);
  state.current = [];
}

function applyHatchCode(state: HatchScan, code: number, v: number): void {
  if (code === 92) flushHatchLoop(state);
  else if (code === 52) state.angleDeg = v;
  else if (code === 41 && v > 0) state.scale = v;
  else if (code === 10) state.px = v;
  else if (code === 20 && state.px !== null) {
    state.current.push({ x: state.px, y: v });
    state.px = null;
  }
}

/** Reads a DXF `HATCH` entity boundary loops and emits diagonal hatch fill lines (#735). */
export function readHatchEntity(cursor: DxfCursor, header: EntityFields): DxfEntity[] {
  const state: HatchScan = { loops: [], current: [], angleDeg: 45, scale: 1, px: null };
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
    if (applyCommonMetaCode(header, cursor.code, cursor.value)) continue;
    const v = Number.parseFloat(cursor.value);
    if (Number.isFinite(v)) applyHatchCode(state, cursor.code, v);
  }
  flushHatchLoop(state);

  const meta = buildEntityMeta(header);
  const out: DxfEntity[] = [];
  for (const loop of state.loops) {
    out.push({ kind: "lwpolyline", points: loop, closed: true, ...meta });
    out.push(...buildHatchFillLines(loop, state.angleDeg, Math.max(4, state.scale * 6), meta));
  }
  return out;
}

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
