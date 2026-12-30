import type { DxfEntity, DxfPoint } from "./dxf-parser.js";

/** Maximum absolute coordinate magnitude supported for DXF hatch fill (#1512). */
export const MAX_DXF_HATCH_COORD = 1e9;
/** Maximum scanline iterations permitted when generating DXF hatch fill lines (#1512, #4054). */
export const MAX_DXF_HATCH_FILL_ITERATIONS = 8192;
/** Maximum number of fill line segments emitted for a single DXF hatch (#1512, #4054). */
export const MAX_DXF_HATCH_FILL_LINES = 4096;

export const HATCH_COORD_LIMIT_WARNING =
  "DXF hatch coordinates exceed supported limit (1e9); fill skipped.";
const HATCH_LINE_LIMIT_WARNING = `DXF hatch fill line limit (${MAX_DXF_HATCH_FILL_LINES}) reached; fill truncated.`;
const HATCH_PATTERN_OFFSET_WARNING =
  "DXF hatch pattern line has an invalid or nonrepeating offset.";
export const HATCH_ITER_LIMIT_WARNING = `DXF hatch fill iteration limit (${MAX_DXF_HATCH_FILL_ITERATIONS}) reached; fill truncated.`;

export function pushHatchWarningOnce(warnings: string[] | undefined, msg: string): void {
  if (warnings && !warnings.includes(msg)) warnings.push(msg);
}

export function hasValidHatchCoords(loops: readonly (readonly DxfPoint[])[]): boolean {
  for (const loop of loops) {
    for (const p of loop) {
      if (
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.y) ||
        Math.abs(p.x) > MAX_DXF_HATCH_COORD ||
        Math.abs(p.y) > MAX_DXF_HATCH_COORD
      ) {
        return false;
      }
    }
  }
  return true;
}

export function isValidHatchArcParams(
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
): boolean {
  return (
    Number.isFinite(cx) &&
    Number.isFinite(cy) &&
    Number.isFinite(r) &&
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    Math.abs(cx) <= MAX_DXF_HATCH_COORD &&
    Math.abs(cy) <= MAX_DXF_HATCH_COORD &&
    r <= MAX_DXF_HATCH_COORD
  );
}

function scanlineIntersectionsX(rot: readonly DxfPoint[], y: number): number[] {
  const xs: number[] = [];
  for (let i = 0; i < rot.length; i++) {
    const a = rot[i];
    const b = rot[(i + 1) % rot.length];
    if (!a || !b || a.y === b.y) continue;
    if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
      const x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
      if (Number.isFinite(x)) xs.push(x);
    }
  }
  return xs;
}

export interface HatchBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function hatchBounds(rotLoops: readonly (readonly DxfPoint[])[]): HatchBounds {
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

function emitScanlineSegments(
  rotLoops: readonly (readonly DxfPoint[])[],
  y: number,
  ic: number,
  is: number,
  meta: { layer?: string; colorIndex?: number; trueColor?: number },
  out: DxfEntity[],
): boolean {
  const xs: number[] = [];
  for (const rot of rotLoops) xs.push(...scanlineIntersectionsX(rot, y));
  xs.sort((u, v) => u - v);
  const capacity = MAX_DXF_HATCH_FILL_LINES - out.length;
  for (let k = 0; k + 1 < xs.length && k / 2 < capacity; k += 2) {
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
  return Math.floor(xs.length / 2) <= capacity;
}

type HatchMeta = { layer?: string; colorIndex?: number; trueColor?: number };

interface HatchFillState {
  entities: DxfEntity[];
  remainingIterations: number;
}

function appendHatchScanlines(
  rotLoops: readonly (readonly DxfPoint[])[],
  maxY: number,
  firstY: number,
  step: number,
  ic: number,
  is: number,
  meta: HatchMeta,
  state: HatchFillState,
  warningsOut?: string[],
): void {
  if (!Number.isFinite(step) || step <= 0) {
    pushHatchWarningOnce(warningsOut, HATCH_COORD_LIMIT_WARNING);
    return;
  }
  for (let y = firstY; y < maxY; ) {
    if (state.entities.length >= MAX_DXF_HATCH_FILL_LINES) {
      pushHatchWarningOnce(warningsOut, HATCH_LINE_LIMIT_WARNING);
      break;
    }
    if (state.remainingIterations <= 0) {
      pushHatchWarningOnce(warningsOut, HATCH_ITER_LIMIT_WARNING);
      break;
    }
    state.remainingIterations -= 1;
    if (!emitScanlineSegments(rotLoops, y, ic, is, meta, state.entities)) {
      pushHatchWarningOnce(warningsOut, HATCH_LINE_LIMIT_WARNING);
      break;
    }
    const nextY = y + step;
    if (!(nextY > y)) break;
    y = nextY;
  }
}

/** Runs bounded even-odd scanline fill across pre-rotated hatch loops (#831, #1512). */
export function scanHatchFillLines(
  rotLoops: readonly (readonly DxfPoint[])[],
  bounds: HatchBounds,
  step: number,
  ic: number,
  is: number,
  meta: HatchMeta,
  warningsOut?: string[],
): DxfEntity[] {
  const state: HatchFillState = {
    entities: [],
    remainingIterations: MAX_DXF_HATCH_FILL_ITERATIONS,
  };
  appendHatchScanlines(
    rotLoops,
    bounds.maxY,
    bounds.minY + step * 0.5,
    step,
    ic,
    is,
    meta,
    state,
    warningsOut,
  );
  return state.entities;
}

function rotateHatchLoops(loops: readonly (readonly DxfPoint[])[], c: number, s: number) {
  return loops.map((loop) => loop.map((p) => ({ x: p.x * c + p.y * s, y: p.y * c - p.x * s })));
}

/** Matches Rust's boundary-based preview spacing for a hatch without stored pattern lines (#4054). */
export function fallbackHatchSpacing(
  loops: readonly (readonly DxfPoint[])[],
  scale: number,
): number {
  const { minX, maxX, minY, maxY } = hatchBounds(loops);
  const extent = Math.max(maxX - minX, maxY - minY, 1e-6);
  return Math.max(Math.min(scale * 6, extent * 0.5), extent / 256);
}

export interface HatchPatternLine {
  angleDeg: number;
  baseX: number;
  baseY: number;
  offsetX?: number;
  offsetY?: number;
}

function appendPatternLine(
  loops: readonly (readonly DxfPoint[])[],
  line: HatchPatternLine,
  meta: HatchMeta,
  state: HatchFillState,
  warningsOut: string[],
): boolean {
  const rad = ((line.angleDeg % 360) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const { baseX, baseY, offsetX, offsetY } = line;
  if (offsetX === undefined || offsetY === undefined) {
    pushHatchWarningOnce(warningsOut, HATCH_PATTERN_OFFSET_WARNING);
    return false;
  }
  const originY = baseY * c - baseX * s;
  const step = Math.abs(offsetY * c - offsetX * s);
  if (
    !Number.isFinite(originY) ||
    !Number.isFinite(step) ||
    step <= Number.EPSILON * Math.hypot(offsetX, offsetY)
  ) {
    pushHatchWarningOnce(warningsOut, HATCH_PATTERN_OFFSET_WARNING);
    return false;
  }

  const rotated = rotateHatchLoops(loops, c, s);
  const { minY, maxY } = hatchBounds(rotated);
  // Repeat the stored definition in drawing units, keeping the phase of its base point.
  const phase = (originY - minY) % step;
  const firstY = minY + (phase < 0 ? phase + step : phase);
  appendHatchScanlines(rotated, maxY, firstY, step, c, s, meta, state, warningsOut);
  return true;
}

/** Clips stored DXF pattern line repetitions to the same even-odd boundary as the fallback. */
export function buildDefinedHatchFill(
  loops: readonly (readonly DxfPoint[])[],
  pattern: readonly HatchPatternLine[],
  meta: HatchMeta,
  warningsOut: string[],
): DxfEntity[] | undefined {
  const state: HatchFillState = {
    entities: [],
    remainingIterations: MAX_DXF_HATCH_FILL_ITERATIONS,
  };
  let hasValidDefinition = false;
  for (const line of pattern) {
    if (state.entities.length >= MAX_DXF_HATCH_FILL_LINES) {
      pushHatchWarningOnce(warningsOut, HATCH_LINE_LIMIT_WARNING);
      break;
    }
    if (state.remainingIterations <= 0) {
      pushHatchWarningOnce(warningsOut, HATCH_ITER_LIMIT_WARNING);
      break;
    }
    if (appendPatternLine(loops, line, meta, state, warningsOut)) hasValidDefinition = true;
  }
  return hasValidDefinition ? state.entities : undefined;
}

/** Builds even-odd scanline fill lines for a patterned DXF hatch within safe bounds (#831, #1512). */
export function buildHatchFillLines(
  loops: readonly (readonly DxfPoint[])[],
  angleDeg: number,
  spacing: number,
  meta: HatchMeta,
  warningsOut?: string[],
): DxfEntity[] {
  const valid = loops.filter((l) => l.length >= 3);
  if (valid.length === 0) return [];
  if (!hasValidHatchCoords(valid)) {
    pushHatchWarningOnce(warningsOut, HATCH_COORD_LIMIT_WARNING);
    return [];
  }
  const safeAngle = Number.isFinite(angleDeg) ? angleDeg : 45;
  const rad = (safeAngle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rotLoops = rotateHatchLoops(valid, c, s);
  const b = hatchBounds(rotLoops);
  const spanX = b.maxX - b.minX;
  const spanY = b.maxY - b.minY;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) {
    pushHatchWarningOnce(warningsOut, HATCH_COORD_LIMIT_WARNING);
    return [];
  }
  const safeSpacing = Number.isFinite(spacing) && spacing > 0 ? spacing : 4;
  const step = Math.max(safeSpacing, Math.max(spanX, spanY, 1) / MAX_DXF_HATCH_FILL_LINES);
  return scanHatchFillLines(rotLoops, b, step, c, s, meta, warningsOut);
}
