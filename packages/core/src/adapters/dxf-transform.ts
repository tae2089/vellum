import { VellumError } from "../errors.js";
import {
  type Affine2D,
  applyAffine,
  buildInsertAffine,
  IDENTITY_AFFINE,
  mulAffine,
  normalizeDeg,
} from "./dxf-bulge.js";
import type { DxfBlockDef, DxfEntity, DxfInsertRef, DxfPoint, RawDxfItem } from "./dxf-parser.js";

export const MAX_INSERT_DEPTH = 8;
export const MAX_ARRAY_INSTANCES = 4096;
export const MAX_EXPANDED_ENTITIES = 100_000;
/** Maximum total block expansion calls across an entire DXF document (#1284). */
export const MAX_BLOCK_EXPANSIONS = 150_000;
/** Maximum cumulative expanded point count across unfolded DXF geometry (#1284). */
export const MAX_EXPANDED_POINTS = 500_000;

interface ExpandBudget {
  expansions: number;
  points: number;
}

function countEntityPoints(e: DxfEntity): number {
  if (e.kind === "line") return 2;
  if (e.kind === "lwpolyline") return e.points.length;
  if (e.kind === "hatch") {
    let total = 0;
    for (const loop of e.loops) total += loop.length;
    return total;
  }
  return 1;
}

function tessellateArcAffine(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
  m: Affine2D,
  closed: boolean,
): DxfPoint[] {
  const sweep = closed ? 360 : normalizeDeg(endDeg - startDeg) || 360;
  const steps = Math.max(12, Math.min(64, Math.ceil((sweep / 360) * 32)));
  const pts: DxfPoint[] = [];
  const limit = closed ? steps : steps + 1;
  for (let i = 0; i < limit; i++) {
    const rad = ((startDeg + (sweep * i) / steps) * Math.PI) / 180;
    pts.push(applyAffine(m, cx + r * Math.cos(rad), cy + r * Math.sin(rad)));
  }
  return pts;
}

function ellipseSpan(startParam: number, endParam: number): number {
  let span = endParam - startParam;
  if (Math.abs(span) >= Math.PI * 2 - 1e-3) return Math.PI * 2;
  while (span <= 0) span += Math.PI * 2;
  return span;
}

function tessellateEllipseAffine(
  e: Extract<DxfEntity, { kind: "ellipse" }>,
  m: Affine2D,
): DxfPoint[] {
  const minorX = -e.majorY * e.ratio;
  const minorY = e.majorX * e.ratio;
  const span = ellipseSpan(e.startParam, e.endParam);
  const closed = Math.abs(span - Math.PI * 2) < 1e-3;
  const steps = Math.max(16, Math.min(64, Math.ceil((span / (Math.PI * 2)) * 36)));
  const limit = closed ? steps : steps + 1;
  const pts: DxfPoint[] = [];
  for (let i = 0; i < limit; i++) {
    const t = e.startParam + (span * i) / steps;
    const wx = e.cx + e.majorX * Math.cos(t) + minorX * Math.sin(t);
    const wy = e.cy + e.majorY * Math.cos(t) + minorY * Math.sin(t);
    pts.push(applyAffine(m, wx, wy));
  }
  return pts;
}

function transformAngle(deg: number, m: Affine2D): number {
  const rad = (deg * Math.PI) / 180;
  const vx = m.a * Math.cos(rad) + m.c * Math.sin(rad);
  const vy = m.b * Math.cos(rad) + m.d * Math.sin(rad);
  return normalizeDeg((Math.atan2(vy, vx) * 180) / Math.PI);
}

function transformTextEntity(
  e: Extract<DxfEntity, { kind: "text" }>,
  m: Affine2D,
  syMag: number,
  withMeta: <T extends object>(base: T) => T,
): DxfEntity {
  const pt = applyAffine(m, e.x, e.y);
  const pt2 = e.x2 !== undefined && e.y2 !== undefined ? applyAffine(m, e.x2, e.y2) : undefined;
  // Always transform angle (including omitted 0°) so rotated INSERT matches direct placement (#1196).
  const nextRot = pt2
    ? normalizeDeg((Math.atan2(pt2.y - pt.y, pt2.x - pt.x) * 180) / Math.PI)
    : transformAngle(e.rotationDeg ?? 0, m);
  return withMeta({
    kind: "text" as const,
    x: pt.x,
    y: pt.y,
    ...(pt2 ? { x2: pt2.x, y2: pt2.y } : {}),
    height: e.height * syMag,
    text: e.text,
    ...(Math.abs(nextRot) > 1e-6 && Math.abs(nextRot - 360) > 1e-6 ? { rotationDeg: nextRot } : {}),
    ...(e.hAlign !== undefined ? { hAlign: e.hAlign } : {}),
    ...(e.vAlign !== undefined ? { vAlign: e.vAlign } : {}),
  });
}

function transformCurveEntity(
  e: Extract<DxfEntity, { kind: "circle" | "arc" | "ellipse" }>,
  m: Affine2D,
  sxMag: number,
  uniform: boolean,
  det: number,
  withMeta: <T extends object>(base: T) => T,
): DxfEntity {
  if (e.kind === "ellipse") {
    const isIdentity =
      Math.abs(m.a - 1) < 1e-9 &&
      Math.abs(m.b) < 1e-9 &&
      Math.abs(m.c) < 1e-9 &&
      Math.abs(m.d - 1) < 1e-9 &&
      Math.abs(m.tx) < 1e-9 &&
      Math.abs(m.ty) < 1e-9;
    if (isIdentity) return withMeta({ ...e });
    const span = ellipseSpan(e.startParam, e.endParam);
    return withMeta({
      kind: "lwpolyline" as const,
      points: tessellateEllipseAffine(e, m),
      closed: Math.abs(span - Math.PI * 2) < 1e-3,
    });
  }
  if (!uniform) {
    const isCircle = e.kind === "circle";
    return withMeta({
      kind: "lwpolyline" as const,
      points: tessellateArcAffine(
        e.cx,
        e.cy,
        e.r,
        isCircle ? 0 : e.startDeg,
        isCircle ? 360 : e.endDeg,
        m,
        isCircle,
      ),
      closed: isCircle,
    });
  }
  const c = applyAffine(m, e.cx, e.cy);
  if (e.kind === "circle") {
    return withMeta({ kind: "circle" as const, cx: c.x, cy: c.y, r: e.r * sxMag });
  }
  const sDeg = transformAngle(e.startDeg, m);
  const eDeg = transformAngle(e.endDeg, m);
  return withMeta({
    kind: "arc" as const,
    cx: c.x,
    cy: c.y,
    r: e.r * sxMag,
    startDeg: det < 0 ? eDeg : sDeg,
    endDeg: det < 0 ? sDeg : eDeg,
  });
}

function transformEntity(
  e: DxfEntity,
  m: Affine2D,
  fallbackLayer?: string,
  fallbackColor?: number,
  fallbackTrueColor?: number,
): DxfEntity {
  const layer = e.layer && e.layer !== "0" ? e.layer : fallbackLayer;
  const colorIndex = e.colorIndex === 0 ? fallbackColor : e.colorIndex;
  const trueColor =
    e.trueColor !== undefined ? e.trueColor : e.colorIndex === 0 ? fallbackTrueColor : undefined;
  const withMeta = <T extends object>(base: T) => ({
    ...base,
    ...(layer ? { layer } : {}),
    ...(colorIndex !== undefined ? { colorIndex } : {}),
    ...(trueColor !== undefined ? { trueColor } : {}),
  });
  const sxMag = Math.hypot(m.a, m.b);
  const syMag = Math.hypot(m.c, m.d);
  if (e.kind === "line") {
    const p1 = applyAffine(m, e.x1, e.y1);
    const p2 = applyAffine(m, e.x2, e.y2);
    return withMeta({ kind: "line" as const, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
  }
  if (e.kind === "hatch") {
    return withMeta({
      kind: "hatch" as const,
      loops: e.loops.map((loop) => loop.map((p) => applyAffine(m, p.x, p.y))),
      solid: e.solid,
    });
  }
  if (e.kind === "lwpolyline") {
    return withMeta({
      kind: "lwpolyline" as const,
      points: e.points.map((p) => applyAffine(m, p.x, p.y)),
      closed: e.closed,
    });
  }
  if (e.kind === "text") return transformTextEntity(e, m, syMag, withMeta);
  // Require both orthogonal columns and relative scale equality (#1193, #1194).
  const dot = Math.abs(m.a * m.c + m.b * m.d);
  const isOrthogonal = dot <= sxMag * syMag * 1e-4;
  const uniform = isOrthogonal && Math.abs(sxMag - syMag) <= Math.max(sxMag, syMag, 1e-12) * 1e-4;
  return transformCurveEntity(e, m, sxMag, uniform, m.a * m.d - m.b * m.c, withMeta);
}

function resolveInsertColor(
  item: DxfInsertRef,
  parentColor: number | undefined,
  parentTrueColor: number | undefined,
): { insertColor: number | undefined; insertTrueColor: number | undefined } {
  const hasOwnColor =
    item.trueColor !== undefined ||
    (item.colorIndex !== undefined && item.colorIndex !== 0 && item.colorIndex !== 256);
  return {
    insertColor: hasOwnColor ? item.colorIndex : parentColor,
    insertTrueColor:
      item.trueColor !== undefined ? item.trueColor : hasOwnColor ? undefined : parentTrueColor,
  };
}

function expandArrayInsert(
  item: DxfInsertRef,
  def: DxfBlockDef,
  parentMatrix: Affine2D,
  parentLayer: string | undefined,
  parentColor: number | undefined,
  parentTrueColor: number | undefined,
  blocks: ReadonlyMap<string, DxfBlockDef>,
  out: DxfEntity[],
  stack: Set<string>,
  depth: number,
  warnings: string[],
  missingBlocks: Set<string>,
  budget: ExpandBudget,
): void {
  const cols = Math.max(1, item.colCount ?? 1);
  const rows = Math.max(1, item.rowCount ?? 1);
  const colSpacing = item.colSpacing ?? 0;
  const rowSpacing = item.rowSpacing ?? 0;
  const total = cols * rows;
  if (total > MAX_ARRAY_INSTANCES) {
    warnings.push(
      `DXF array INSERT "${item.blockName}" (${cols}x${rows}) capped at ${MAX_ARRAY_INSTANCES} instances.`,
    );
  }
  const rad = (item.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const layer = item.layer && item.layer !== "0" ? item.layer : parentLayer;
  const { insertColor, insertTrueColor } = resolveInsertColor(item, parentColor, parentTrueColor);
  const blockKey = item.blockName.toUpperCase();
  let emitted = 0;
  for (let r = 0; r < rows && emitted < MAX_ARRAY_INSTANCES; r++) {
    for (let c = 0; c < cols && emitted < MAX_ARRAY_INSTANCES; c++) {
      budget.expansions += 1;
      if (budget.expansions > MAX_BLOCK_EXPANSIONS) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          `DXF block expansion exceeds maximum allowed expansion count (${MAX_BLOCK_EXPANSIONS}).`,
        );
      }
      emitted += 1;
      const lx = c * colSpacing;
      const ly = r * rowSpacing;
      const ix = item.x + lx * cos - ly * sin;
      const iy = item.y + lx * sin + ly * cos;
      const childMatrix = buildInsertAffine(
        ix,
        iy,
        item.scaleX,
        item.scaleY,
        item.rotationDeg,
        def.baseX,
        def.baseY,
      );
      const effectiveMatrix = mulAffine(parentMatrix, childMatrix);
      stack.add(blockKey);
      expandInsertItemsWithMatrix(
        def.items,
        blocks,
        effectiveMatrix,
        layer,
        insertColor,
        insertTrueColor,
        out,
        stack,
        depth + 1,
        warnings,
        missingBlocks,
        budget,
      );
      stack.delete(blockKey);
    }
  }
}

function expandInsertItemsWithMatrix(
  items: readonly RawDxfItem[],
  blocks: ReadonlyMap<string, DxfBlockDef>,
  matrix: Affine2D,
  fallbackLayer: string | undefined,
  fallbackColor: number | undefined,
  fallbackTrueColor: number | undefined,
  out: DxfEntity[],
  stack: Set<string>,
  depth: number,
  warnings: string[],
  missingBlocks: Set<string>,
  budget: ExpandBudget,
): void {
  if (depth > MAX_INSERT_DEPTH) return;
  for (const item of items) {
    if (item.kind !== "insert") {
      if (out.length >= MAX_EXPANDED_ENTITIES) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          `DXF block expansion exceeds maximum allowed entity limit (${MAX_EXPANDED_ENTITIES}).`,
        );
      }
      const transformed = transformEntity(
        item,
        matrix,
        fallbackLayer,
        fallbackColor,
        fallbackTrueColor,
      );
      budget.points += countEntityPoints(transformed);
      if (budget.points > MAX_EXPANDED_POINTS) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          `DXF block expansion exceeds maximum allowed point limit (${MAX_EXPANDED_POINTS}).`,
        );
      }
      out.push(transformed);
      continue;
    }
    const blockKey = item.blockName.toUpperCase();
    const def = blocks.get(blockKey) ?? blocks.get(item.blockName);
    if (!def) {
      if (!missingBlocks.has(blockKey)) {
        missingBlocks.add(blockKey);
        warnings.push(`Missing DXF block definition: "${item.blockName}".`);
      }
      continue;
    }
    if (stack.has(blockKey)) continue;
    expandArrayInsert(
      item,
      def,
      matrix,
      fallbackLayer,
      fallbackColor,
      fallbackTrueColor,
      blocks,
      out,
      stack,
      depth,
      warnings,
      missingBlocks,
      budget,
    );
  }
}

/** Recursively expands DXF `INSERT` (including array inserts) using 2D affine composition (#481, #491, #1284, #1491, #1494). */
export function expandInsertItems(
  items: readonly RawDxfItem[],
  blocks: ReadonlyMap<string, DxfBlockDef>,
  out: DxfEntity[],
  warnings: string[] = [],
): void {
  expandInsertItemsWithMatrix(
    items,
    blocks,
    IDENTITY_AFFINE,
    undefined,
    undefined,
    undefined,
    out,
    new Set(),
    0,
    warnings,
    new Set(),
    { expansions: 0, points: 0 },
  );
}
