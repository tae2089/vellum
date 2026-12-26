import { expandPolylineBulges } from "./dxf-bulge.js";
import { buildEntityMeta } from "./dxf-entity-build.js";
import type { DxfEntity, DxfPoint } from "./dxf-parser.js";
import { type DxfCursor, type EntityFields, nextDxfPair } from "./dxf-scanner.js";

function applyCommonMeta(header: EntityFields, code: number, raw: string): boolean {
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
  return xs;
}

function rotatedBounds(rotLoops: readonly (readonly DxfPoint[])[]) {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const rot of rotLoops) {
    for (const p of rot) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  }
  return { minX, maxX, minY, maxY };
}

function buildHatchFillLines(
  loops: readonly (readonly DxfPoint[])[],
  angleDeg: number,
  spacing: number,
  meta: { layer?: string; colorIndex?: number },
): DxfEntity[] {
  const valid = loops.filter((l) => l.length >= 3);
  if (valid.length === 0) return [];
  const rad = (-angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rotLoops = valid.map((loop) =>
    loop.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c })),
  );
  const b = rotatedBounds(rotLoops);
  const step = Math.max(spacing, Math.max(b.maxX - b.minX, b.maxY - b.minY, 1) / 24);
  const out: DxfEntity[] = [];
  const ic = Math.cos(-rad);
  const is = Math.sin(-rad);
  for (let y = b.minY + step * 0.5; y < b.maxY && out.length < 64; y += step) {
    // Combine outer and inner hole loops under even-odd rule so holes stay unfilled (#831).
    const xs: number[] = [];
    for (const rot of rotLoops) xs.push(...scanlineIntersectionsX(rot, y));
    xs.sort((u, v) => u - v);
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

interface HatchLoop {
  points: DxfPoint[];
  isOuter: boolean;
}

interface HatchScan {
  loops: HatchLoop[];
  current: DxfPoint[];
  bulges: number[];
  pathFlags: number;
  expectedVerts: number;
  edgeMode: boolean;
  edgeType: number;
  px: number | null;
  py: number | null;
  arcRadius: number | null;
  arcStartDeg: number;
  arcEndDeg: number;
  angleDeg: number;
  scale: number;
  warnings: string[];
  inSeedSection: boolean;
}

function flushArcEdge(state: HatchScan): void {
  if (state.px === null || state.py === null || state.arcRadius === null || state.arcRadius <= 0) {
    return;
  }
  const cx = state.px;
  const cy = state.py;
  const r = state.arcRadius;
  let sweep = state.arcEndDeg - state.arcStartDeg;
  if (sweep <= 0) sweep += 360;
  const steps = Math.max(12, Math.min(48, Math.round(sweep / 15)));
  for (let i = 0; i <= steps; i++) {
    const rad = ((state.arcStartDeg + (sweep * i) / steps) * Math.PI) / 180;
    state.current.push({ x: cx + Math.cos(rad) * r, y: cy + Math.sin(rad) * r });
  }
  state.px = null;
  state.py = null;
  state.arcRadius = null;
}

function flushHatchLoop(state: HatchScan): void {
  if (state.edgeMode && state.edgeType === 2) flushArcEdge(state);
  if (state.current.length >= 2) {
    const points =
      !state.edgeMode && state.bulges.some((b) => Math.abs(b) > 1e-6)
        ? expandPolylineBulges(state.current, state.bulges, true)
        : state.current;
    state.loops.push({
      points,
      isOuter: (state.pathFlags & 1) !== 0 || state.loops.length === 0,
    });
  }
  state.current = [];
  state.bulges = [];
  state.expectedVerts = -1;
  state.edgeMode = false;
  state.edgeType = 0;
  state.px = null;
  state.py = null;
  state.arcRadius = null;
}

function applyHatchEdgeCode(state: HatchScan, code: number, v: number): boolean {
  if (code === 72 && state.edgeMode) {
    if (state.edgeType === 2) flushArcEdge(state);
    state.edgeType = v;
    if (v === 3 || v === 4) state.warnings.push(`Unsupported DXF hatch edge type ${v}.`);
    return true;
  }
  if (state.edgeType !== 2) return false;
  if (code === 40) {
    state.arcRadius = v;
    return true;
  }
  if (code === 50) {
    state.arcStartDeg = v;
    return true;
  }
  if (code === 51) {
    state.arcEndDeg = v;
    flushArcEdge(state);
    return true;
  }
  return false;
}

function applyHatchCoordCode(state: HatchScan, code: number, v: number): void {
  if (state.inSeedSection) return;
  if (code === 10) {
    state.px = v;
    return;
  }
  if (code !== 20 || state.px === null) return;
  if (state.edgeMode && state.edgeType === 2) {
    state.py = v;
    return;
  }
  if (state.expectedVerts < 0 || state.current.length < state.expectedVerts) {
    state.current.push({ x: state.px, y: v });
    if (!state.edgeMode) state.bulges.push(0);
  }
  state.px = null;
}

function applyHatchCode(state: HatchScan, code: number, v: number): void {
  if (code === 92) {
    flushHatchLoop(state);
    state.pathFlags = v;
    state.edgeMode = (v & 2) === 0;
    state.inSeedSection = false;
  } else if (code === 98 || code === 75 || code === 76) {
    flushHatchLoop(state);
    state.inSeedSection = true;
  } else if (code === 93) state.expectedVerts = Math.max(0, Math.floor(v));
  else if (code === 42 && !state.edgeMode && !state.inSeedSection && state.bulges.length > 0) {
    state.bulges[state.bulges.length - 1] = v;
  } else if (code === 52) state.angleDeg = v;
  else if (code === 41 && v > 0) state.scale = v;
  else if (!applyHatchEdgeCode(state, code, v)) applyHatchCoordCode(state, code, v);
}

/** Reads a DXF `HATCH` entity boundary loops respecting vertex counts, arc edges, holes, and seed points (#735, #831). */
export function readHatchEntity(
  cursor: DxfCursor,
  header: EntityFields,
  warningsOut?: string[],
): DxfEntity[] {
  const state: HatchScan = {
    loops: [],
    current: [],
    bulges: [],
    pathFlags: 0,
    expectedVerts: -1,
    edgeMode: false,
    edgeType: 0,
    px: null,
    py: null,
    arcRadius: null,
    arcStartDeg: 0,
    arcEndDeg: 360,
    angleDeg: 45,
    scale: 1,
    warnings: [],
    inSeedSection: false,
  };
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
    if (applyCommonMeta(header, cursor.code, cursor.value)) continue;
    const v = Number.parseFloat(cursor.value);
    if (Number.isFinite(v)) applyHatchCode(state, cursor.code, v);
  }
  flushHatchLoop(state);
  if (warningsOut && state.warnings.length > 0) warningsOut.push(...state.warnings);

  const meta = buildEntityMeta(header);
  const out: DxfEntity[] = state.loops.map((loop) => ({
    kind: "lwpolyline",
    points: loop.points,
    closed: true,
    ...meta,
  }));
  const fillLoops = state.loops.map((l) => l.points);
  out.push(...buildHatchFillLines(fillLoops, state.angleDeg, Math.max(4, state.scale * 6), meta));
  return out;
}
