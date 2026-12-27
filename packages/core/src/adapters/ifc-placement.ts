import { extractStepArg, skipStepQuotedString } from "./ifc-step-scan.js";

export {
  createIfcUnitMaps,
  IFC_UNKNOWN_UNIT_WARNING,
  type IfcUnitEntry,
  type IfcUnitMaps,
  ingestUnitLine,
  parseIfcLengthUnit,
  resolveIfcLengthUnit,
} from "./ifc-units.js";

export interface IfcTransform2D {
  x: number;
  y: number;
  cos: number;
  sin: number;
}

export interface IfcPlacementMaps {
  points: Map<number, readonly [number, number]>;
  directions: Map<number, readonly [number, number]>;
  axisPlacements: Map<number, { locId: number; refDirId: number | null }>;
  localPlacements: Map<number, { parentId: number | null; axisId: number | null }>;
  unsupportedCounts: Map<string, number>;
}

/** Maximum nesting depth allowed when resolving `IFCLOCALPLACEMENT` chains (#1292). */
export const MAX_IFC_PLACEMENT_DEPTH = 64;

/** Privacy-safe warning emitted when placement nesting exceeds {@link MAX_IFC_PLACEMENT_DEPTH} (#1292). */
export const IFC_PLACEMENT_DEPTH_WARNING =
  "Some IFC placement chains exceeded the maximum nesting depth and were truncated.";

export interface IfcPlacementResolutionStats {
  cacheHits: number;
  cacheMisses: number;
  depthExceeded: boolean;
  maxDepthSeen: number;
}

export interface IfcPlacementCache {
  transforms: Map<number, IfcTransform2D | null>;
  failedDepth: Map<number, number>;
  stats: IfcPlacementResolutionStats;
}

export function createIfcPlacementCache(): IfcPlacementCache {
  return {
    transforms: new Map(),
    failedDepth: new Map(),
    stats: { cacheHits: 0, cacheMisses: 0, depthExceeded: false, maxDepthSeen: 0 },
  };
}

const IDENTITY_TRANSFORM: IfcTransform2D = { x: 0, y: 0, cos: 1, sin: 0 };

/**
 * Extracts STEP `#id` references outside single-quoted string literals (`''`-escaped) (#1661).
 */
export function parseStepRefs(arg: string): number[] {
  const refs: number[] = [];
  const len = arg.length;
  let i = 0;
  while (i < len) {
    const ch = arg.charCodeAt(i);
    if (ch === 39) {
      i = skipStepQuotedString(arg, i);
      continue;
    }
    if (ch !== 35) {
      i += 1;
      continue;
    }
    let j = i + 1;
    let num = 0;
    while (j < len) {
      const code = arg.charCodeAt(j);
      if (code < 48 || code > 57) break;
      num = num * 10 + (code - 48);
      j += 1;
    }
    if (j > i + 1) refs.push(num);
    i = j;
  }
  return refs;
}

function isTupleNumberChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    code === 45 || // '-'
    code === 43 || // '+'
    code === 46 || // '.'
    code === 44 || // ','
    code === 101 || // 'e'
    code === 69 || // 'E'
    code <= 32
  );
}

function parseTuple2D(rawArgs: string): readonly [number, number] | undefined {
  const open = rawArgs.indexOf("(");
  if (open < 0) return undefined;
  const close = rawArgs.indexOf(")", open + 1);
  if (close < 0) return undefined;
  const inner = rawArgs.slice(open + 1, close);
  for (let i = 0; i < inner.length; i++) {
    if (!isTupleNumberChar(inner.charCodeAt(i))) return undefined;
  }
  const nums = inner.split(",").map((s) => Number.parseFloat(s.trim()));
  return nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])
    ? [nums[0] ?? 0, nums[1] ?? 0]
    : undefined;
}

function directionToUnit(dir: readonly [number, number] | undefined): {
  cos: number;
  sin: number;
} {
  if (!dir) return { cos: 1, sin: 0 };
  const len = Math.hypot(dir[0], dir[1]);
  if (!(len > 1e-12)) return { cos: 1, sin: 0 };
  return { cos: dir[0] / len, sin: dir[1] / len };
}

function firstRefFromArg(arg: string | undefined): number | null {
  if (!arg || arg === "$" || arg === "*") return null;
  const refs = parseStepRefs(arg);
  return refs[0] ?? null;
}

function parseAxisPlacementArgs(
  type: string,
  rawArgs: string,
): { locId: number; refDirId: number | null } | null {
  const locId = firstRefFromArg(extractStepArg(rawArgs, 0));
  if (locId === null) return null;
  // IFCAXIS2PLACEMENT2D: (Location, RefDirection)
  // IFCAXIS2PLACEMENT3D: (Location, Axis, RefDirection)
  const refIdx = type === "IFCAXIS2PLACEMENT2D" ? 1 : 2;
  return { locId, refDirId: firstRefFromArg(extractStepArg(rawArgs, refIdx)) };
}

/** Ingests STEP geometry/placement entities (`IFCCARTESIANPOINT`, `IFCDIRECTION`, `IFCAXIS2PLACEMENT*`, `IFCLOCALPLACEMENT`). */
export function ingestPlacementLine(
  id: number,
  type: string,
  rawArgs: string,
  maps: IfcPlacementMaps,
): boolean {
  if (type === "IFCCARTESIANPOINT") {
    const pt = parseTuple2D(rawArgs);
    if (pt) maps.points.set(id, pt);
    return true;
  }
  if (type === "IFCDIRECTION") {
    const dir = parseTuple2D(rawArgs);
    if (dir) maps.directions.set(id, dir);
    return true;
  }
  if (type === "IFCAXIS2PLACEMENT3D" || type === "IFCAXIS2PLACEMENT2D") {
    const axis = parseAxisPlacementArgs(type, rawArgs);
    if (axis) maps.axisPlacements.set(id, axis);
    return true;
  }
  if (type === "IFCLOCALPLACEMENT") {
    maps.localPlacements.set(id, {
      parentId: firstRefFromArg(extractStepArg(rawArgs, 0)),
      axisId: firstRefFromArg(extractStepArg(rawArgs, 1)),
    });
    return true;
  }
  return false;
}

interface ResolveOutcome {
  transform: IfcTransform2D | undefined;
  complete: boolean;
}

export interface ResolvePlacementOptions {
  cache?: IfcPlacementCache;
  depth?: number;
  maxDepth?: number;
}

function resolveLeafTransform(id: number, maps: IfcPlacementMaps): IfcTransform2D | undefined {
  const directPt = maps.points.get(id);
  if (directPt) return { x: directPt[0], y: directPt[1], cos: 1, sin: 0 };
  const axis = maps.axisPlacements.get(id);
  if (!axis) return undefined;
  const pt = maps.points.get(axis.locId) ?? [0, 0];
  const dir = axis.refDirId !== null ? maps.directions.get(axis.refDirId) : undefined;
  const { cos, sin } = directionToUnit(dir);
  return { x: pt[0], y: pt[1], cos, sin };
}

function composeTransforms(parent: IfcTransform2D, own: IfcTransform2D): IfcTransform2D {
  return {
    x: parent.x + own.x * parent.cos - own.y * parent.sin,
    y: parent.y + own.x * parent.sin + own.y * parent.cos,
    cos: parent.cos * own.cos - parent.sin * own.sin,
    sin: parent.sin * own.cos + parent.cos * own.sin,
  };
}

function checkResolveGuard(
  id: number,
  visited: Set<number>,
  cache: IfcPlacementCache | undefined,
  depth: number,
  maxDepth: number,
): ResolveOutcome | null {
  if (cache && depth > cache.stats.maxDepthSeen) cache.stats.maxDepthSeen = depth;
  if (cache?.transforms.has(id)) {
    cache.stats.cacheHits += 1;
    const hit = cache.transforms.get(id) ?? null;
    return { transform: hit ?? undefined, complete: true };
  }
  if (visited.has(id)) return { transform: undefined, complete: false };
  const prevFailDepth = cache?.failedDepth.get(id);
  if (prevFailDepth !== undefined && depth >= prevFailDepth) {
    if (cache) cache.stats.depthExceeded = true;
    return { transform: undefined, complete: false };
  }
  if (depth > maxDepth) {
    if (cache) {
      cache.stats.depthExceeded = true;
      cache.failedDepth.set(id, depth);
    }
    return { transform: undefined, complete: false };
  }
  return null;
}

function resolveWithState(
  id: number,
  maps: IfcPlacementMaps,
  visited: Set<number>,
  cache: IfcPlacementCache | undefined,
  depth: number,
  maxDepth: number,
): ResolveOutcome {
  const guarded = checkResolveGuard(id, visited, cache, depth, maxDepth);
  if (guarded) return guarded;
  if (cache) cache.stats.cacheMisses += 1;

  const leaf = resolveLeafTransform(id, maps);
  if (leaf) {
    cache?.transforms.set(id, leaf);
    return { transform: leaf, complete: true };
  }
  const local = maps.localPlacements.get(id);
  if (!local) {
    cache?.transforms.set(id, null);
    return { transform: undefined, complete: true };
  }

  visited.add(id);
  const ownRes =
    local.axisId !== null
      ? resolveWithState(local.axisId, maps, visited, cache, depth + 1, maxDepth)
      : { transform: IDENTITY_TRANSFORM, complete: true };
  const parentRes =
    local.parentId !== null
      ? resolveWithState(local.parentId, maps, visited, cache, depth + 1, maxDepth)
      : { transform: IDENTITY_TRANSFORM, complete: true };
  visited.delete(id);

  const transform = composeTransforms(
    parentRes.transform ?? IDENTITY_TRANSFORM,
    ownRes.transform ?? IDENTITY_TRANSFORM,
  );
  const complete = ownRes.complete && parentRes.complete;
  if (complete) cache?.transforms.set(id, transform);
  return { transform, complete };
}

/**
 * Resolves accumulated 2D position + rotation (`RefDirection`) across nested `IFCLOCALPLACEMENT`
 * chains with memoization and nesting depth protection (#1221, #1292).
 */
export function resolvePlacementTransform(
  id: number,
  maps: IfcPlacementMaps,
  visited = new Set<number>(),
  options?: ResolvePlacementOptions,
): IfcTransform2D | undefined {
  const maxDepth = options?.maxDepth ?? MAX_IFC_PLACEMENT_DEPTH;
  const cache = options?.cache ?? createIfcPlacementCache();
  return resolveWithState(id, maps, visited, cache, options?.depth ?? 0, maxDepth).transform;
}

export function resolvePlacementCoord(
  id: number,
  maps: IfcPlacementMaps,
  options?: ResolvePlacementOptions,
): readonly [number, number] | undefined {
  const t = resolvePlacementTransform(id, maps, new Set<number>(), options);
  return t ? [t.x, t.y] : undefined;
}
