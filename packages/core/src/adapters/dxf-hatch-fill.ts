import type { DxfEntity, DxfPoint } from "./dxf-parser.js";

/** Maximum absolute coordinate magnitude supported for DXF hatch fill (#1512). */
export const MAX_DXF_HATCH_COORD = 1e9;
/** Maximum scanline iterations permitted when generating DXF hatch fill lines (#1512, #4054). */
export const MAX_DXF_HATCH_FILL_ITERATIONS = 8192;
/** Maximum number of fill line segments emitted for a single DXF hatch (#1512, #4054). */
export const MAX_DXF_HATCH_FILL_LINES = 4096;

export const HATCH_COORD_LIMIT_WARNING =
  "DXF hatch coordinates exceed supported limit (1e9); fill skipped.";
export const HATCH_ITER_LIMIT_WARNING = `DXF hatch fill iteration limit (${MAX_DXF_HATCH_FILL_ITERATIONS}) reached; fill truncated.`;

export function pushHatchWarningOnce(warnings: string[], msg: string): void {
  if (!warnings.includes(msg)) warnings.push(msg);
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

function rotatedBounds(rotLoops: readonly (readonly DxfPoint[])[]): HatchBounds {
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
): void {
  const xs: number[] = [];
  for (const rot of rotLoops) xs.push(...scanlineIntersectionsX(rot, y));
  xs.sort((u, v) => u - v);
  for (let k = 0; k + 1 < xs.length && out.length < MAX_DXF_HATCH_FILL_LINES; k += 2) {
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

/** Runs bounded even-odd scanline fill across pre-rotated hatch loops (#831, #1512). */
export function scanHatchFillLines(
  rotLoops: readonly (readonly DxfPoint[])[],
  bounds: HatchBounds,
  step: number,
  ic: number,
  is: number,
  meta: { layer?: string; colorIndex?: number; trueColor?: number },
  warningsOut?: string[],
): DxfEntity[] {
  if (!Number.isFinite(step) || step <= 0) {
    if (warningsOut) pushHatchWarningOnce(warningsOut, HATCH_COORD_LIMIT_WARNING);
    return [];
  }
  const out: DxfEntity[] = [];
  let y = bounds.minY + step * 0.5;
  for (let iter = 0; y < bounds.maxY && out.length < MAX_DXF_HATCH_FILL_LINES; iter++) {
    if (iter >= MAX_DXF_HATCH_FILL_ITERATIONS) {
      if (warningsOut) pushHatchWarningOnce(warningsOut, HATCH_ITER_LIMIT_WARNING);
      break;
    }
    emitScanlineSegments(rotLoops, y, ic, is, meta, out);
    const nextY = y + step;
    if (!(nextY > y)) break;
    y = nextY;
  }
  return out;
}

/** Builds even-odd scanline fill lines for a patterned DXF hatch within safe bounds (#831, #1512). */
export function buildHatchFillLines(
  loops: readonly (readonly DxfPoint[])[],
  angleDeg: number,
  spacing: number,
  meta: { layer?: string; colorIndex?: number; trueColor?: number },
  warningsOut?: string[],
): DxfEntity[] {
  const valid = loops.filter((l) => l.length >= 3);
  if (valid.length === 0) return [];
  if (!hasValidHatchCoords(valid)) {
    if (warningsOut) pushHatchWarningOnce(warningsOut, HATCH_COORD_LIMIT_WARNING);
    return [];
  }
  const safeAngle = Number.isFinite(angleDeg) ? angleDeg : 45;
  const rad = (-safeAngle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rotLoops = valid.map((loop) =>
    loop.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c })),
  );
  const b = rotatedBounds(rotLoops);
  const spanX = b.maxX - b.minX;
  const spanY = b.maxY - b.minY;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) {
    if (warningsOut) pushHatchWarningOnce(warningsOut, HATCH_COORD_LIMIT_WARNING);
    return [];
  }
  const safeSpacing = Number.isFinite(spacing) && spacing > 0 ? spacing : 4;
  const step = Math.max(safeSpacing, Math.max(spanX, spanY, 1) / 24);
  return scanHatchFillLines(rotLoops, b, step, Math.cos(-rad), Math.sin(-rad), meta, warningsOut);
}
