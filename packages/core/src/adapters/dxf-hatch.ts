import { expandPolylineBulges, normalizeDeg } from "./dxf-bulge.js";
import { applyDxfCommonMeta, buildEntityMeta } from "./dxf-entity-build.js";
import {
  buildHatchFillLines,
  HATCH_COORD_LIMIT_WARNING,
  hasValidHatchCoords,
  isValidHatchArcParams,
  MAX_DXF_HATCH_COORD,
  MAX_DXF_HATCH_FILL_ITERATIONS,
  MAX_DXF_HATCH_FILL_LINES,
  pushHatchWarningOnce,
  scanHatchFillLines,
} from "./dxf-hatch-fill.js";
import type { DxfEntity, DxfPoint } from "./dxf-parser.js";
import { type DxfCursor, type EntityFields, nextDxfPair } from "./dxf-scanner.js";

export {
  buildHatchFillLines,
  MAX_DXF_HATCH_COORD,
  MAX_DXF_HATCH_FILL_ITERATIONS,
  MAX_DXF_HATCH_FILL_LINES,
  scanHatchFillLines,
};

// Hatches are flattened before viewport scale is known, so the error is measured
// in drawing units. Keep the existing per-edge work cap and angular detail floor.
const HATCH_ARC_CHORD_TOLERANCE = 0.5;
const MAX_HATCH_ARC_SEGMENTS = 48;
const HATCH_ARC_SEGMENT_WARNING = `DXF hatch arc segment limit (${MAX_HATCH_ARC_SEGMENTS}) reached. The curve may exceed the chord tolerance.`;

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
  arcCcw: boolean;
  hasArcEnd: boolean;
  angleDeg: number;
  scale: number;
  patternName: string;
  solidFlag: number;
  hasSolidFlag: boolean;
  warnings: string[];
  inSeedSection: boolean;
}

function resetArcState(state: HatchScan): void {
  state.px = null;
  state.py = null;
  state.arcRadius = null;
  state.arcStartDeg = 0;
  state.arcEndDeg = 360;
  state.arcCcw = true;
  state.hasArcEnd = false;
}

function hatchArcSteps(radius: number, sweep: number): number {
  // Chord sagitta is 2r sin²(θ/4). This form stays precise for large radii.
  const quarterAngle = Math.asin(Math.sqrt(Math.min(1, HATCH_ARC_CHORD_TOLERANCE / (2 * radius))));
  const byTolerance = Math.ceil((sweep * Math.PI) / (180 * 4 * quarterAngle));
  return Math.max(12, Math.round(sweep / 15), byTolerance);
}

function flushArcEdge(state: HatchScan): void {
  const { px: cx, py: cy, arcRadius: r, arcStartDeg, arcEndDeg, arcCcw } = state;
  resetArcState(state);
  if (cx === null || cy === null || r === null || r <= 0) return;
  if (!isValidHatchArcParams(cx, cy, r, arcStartDeg, arcEndDeg)) {
    pushHatchWarningOnce(state.warnings, HATCH_COORD_LIMIT_WARNING);
    return;
  }
  const span = arcEndDeg - arcStartDeg;
  const sweep = Math.abs(span) >= 360 ? 360 : normalizeDeg(span) || 360;
  const requestedSteps = hatchArcSteps(r, sweep);
  const steps = Math.min(requestedSteps, MAX_HATCH_ARC_SEGMENTS);
  if (requestedSteps > steps) pushHatchWarningOnce(state.warnings, HATCH_ARC_SEGMENT_WARNING);
  // DXF clockwise arcs (code 73=0) store negated angles and sweep clockwise (#1651).
  const start = normalizeDeg(arcCcw ? arcStartDeg : -arcStartDeg);
  const dir = arcCcw ? 1 : -1;
  for (let i = 0; i <= steps; i++) {
    const rad = ((start + (dir * sweep * i) / steps) * Math.PI) / 180;
    state.current.push({ x: cx + Math.cos(rad) * r, y: cy + Math.sin(rad) * r });
  }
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
  resetArcState(state);
}

function applyHatchEdgeCode(state: HatchScan, code: number, v: number): boolean {
  if (code === 72 && state.edgeMode) {
    if (state.edgeType === 2) flushArcEdge(state);
    state.edgeType = v;
    if (v === 3 || v === 4) {
      pushHatchWarningOnce(state.warnings, `Unsupported DXF hatch edge type ${v}.`);
    }
    return true;
  }
  if (!state.edgeMode || state.edgeType !== 2) return false;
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
    state.hasArcEnd = true;
    return true;
  }
  if (code === 73) {
    state.arcCcw = v !== 0;
    if (state.hasArcEnd) flushArcEdge(state);
    return true;
  }
  return false;
}

function applyHatchCoordCode(state: HatchScan, code: number, v: number): void {
  if (state.inSeedSection) return;
  if (code === 10) {
    if (state.edgeMode && state.edgeType === 2 && state.hasArcEnd) flushArcEdge(state);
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
  if (code === 70) {
    state.solidFlag = Math.trunc(v);
    state.hasSolidFlag = true;
  } else if (code === 92) {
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

/** Reads a DXF `HATCH` entity boundary loops, CW/CCW arcs, solid fills, and bounded scanlines (#735, #831, #1512, #1651, #1652). */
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
    arcCcw: true,
    hasArcEnd: false,
    angleDeg: 45,
    scale: 1,
    patternName: "",
    solidFlag: 0,
    hasSolidFlag: false,
    warnings: [],
    inSeedSection: false,
  };
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
    if (cursor.code === 2) {
      state.patternName = cursor.value.trim().toUpperCase();
      continue;
    }
    if (applyDxfCommonMeta(header, cursor.code, cursor.value)) continue;
    const v = Number.parseFloat(cursor.value);
    if (Number.isFinite(v)) applyHatchCode(state, cursor.code, v);
  }
  flushHatchLoop(state);

  const meta = buildEntityMeta(header);
  const fillLoops = state.loops.map((l) => l.points).filter((pts) => pts.length >= 3);
  const isSolid = state.hasSolidFlag ? state.solidFlag === 1 : state.patternName === "SOLID";
  const out: DxfEntity[] = [];
  if (fillLoops.length > 0 && !hasValidHatchCoords(fillLoops)) {
    pushHatchWarningOnce(state.warnings, HATCH_COORD_LIMIT_WARNING);
  } else if (isSolid && fillLoops.length > 0) {
    out.push({ kind: "hatch", loops: fillLoops, solid: true, ...meta });
  } else if (fillLoops.length > 0) {
    out.push(
      ...buildHatchFillLines(
        fillLoops,
        state.angleDeg,
        Math.max(4, state.scale * 6),
        meta,
        state.warnings,
      ),
    );
  }
  for (const loop of state.loops) {
    out.push({ kind: "lwpolyline", points: loop.points, closed: true, ...meta });
  }
  if (warningsOut && state.warnings.length > 0) warningsOut.push(...state.warnings);
  return out;
}
