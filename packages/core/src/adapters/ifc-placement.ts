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

const IDENTITY_TRANSFORM: IfcTransform2D = { x: 0, y: 0, cos: 1, sin: 0 };

export function parseStepRefs(arg: string): number[] {
  const refs: number[] = [];
  const len = arg.length;
  let i = 0;
  while (i < len) {
    if (arg.charCodeAt(i) !== 35) {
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

function parseAxisPlacementArgs(
  type: string,
  rawArgs: string,
): { locId: number; refDirId: number | null } | null {
  const parts = rawArgs.split(",");
  const locMatch = /#(\d+)/.exec(parts[0] ?? "")?.[1];
  if (!locMatch) return null;
  // IFCAXIS2PLACEMENT2D: (Location, RefDirection)
  // IFCAXIS2PLACEMENT3D: (Location, Axis, RefDirection)
  const refIdx = type === "IFCAXIS2PLACEMENT2D" ? 1 : 2;
  const refMatch = /#(\d+)/.exec(parts[refIdx] ?? "")?.[1];
  return {
    locId: Number.parseInt(locMatch, 10),
    refDirId: refMatch ? Number.parseInt(refMatch, 10) : null,
  };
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
    const args = rawArgs.split(",");
    const pRef = /#(\d+)/.exec(args[0] ?? "")?.[1];
    const aRef = /#(\d+)/.exec(args[1] ?? "")?.[1];
    maps.localPlacements.set(id, {
      parentId: pRef ? Number.parseInt(pRef, 10) : null,
      axisId: aRef ? Number.parseInt(aRef, 10) : null,
    });
    return true;
  }
  return false;
}

/** Resolves accumulated 2D position + rotation (`RefDirection`) across nested `IFCLOCALPLACEMENT` chains (#1221). */
export function resolvePlacementTransform(
  id: number,
  maps: IfcPlacementMaps,
  visited = new Set<number>(),
): IfcTransform2D | undefined {
  if (visited.has(id)) return undefined;
  visited.add(id);
  const directPt = maps.points.get(id);
  if (directPt) return { x: directPt[0], y: directPt[1], cos: 1, sin: 0 };
  const axis = maps.axisPlacements.get(id);
  if (axis) {
    const pt = maps.points.get(axis.locId) ?? [0, 0];
    const dir = axis.refDirId !== null ? maps.directions.get(axis.refDirId) : undefined;
    const { cos, sin } = directionToUnit(dir);
    return { x: pt[0], y: pt[1], cos, sin };
  }
  const local = maps.localPlacements.get(id);
  if (!local) return undefined;
  const own =
    local.axisId !== null
      ? (resolvePlacementTransform(local.axisId, maps, visited) ?? IDENTITY_TRANSFORM)
      : IDENTITY_TRANSFORM;
  const parent =
    local.parentId !== null
      ? (resolvePlacementTransform(local.parentId, maps, visited) ?? IDENTITY_TRANSFORM)
      : IDENTITY_TRANSFORM;
  const x = parent.x + own.x * parent.cos - own.y * parent.sin;
  const y = parent.y + own.x * parent.sin + own.y * parent.cos;
  const cos = parent.cos * own.cos - parent.sin * own.sin;
  const sin = parent.sin * own.cos + parent.cos * own.sin;
  return { x, y, cos, sin };
}

export function resolvePlacementCoord(
  id: number,
  maps: IfcPlacementMaps,
): readonly [number, number] | undefined {
  const t = resolvePlacementTransform(id, maps);
  return t ? [t.x, t.y] : undefined;
}

const SI_PREFIX_MAP = new Map<string, string>([
  ["MILLI", "mm"],
  ["CENTI", "cm"],
  ["DECI", "dm"],
  ["KILO", "km"],
]);

/** Parses `IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)` into a display length unit label (#1495). */
export function parseIfcLengthUnit(rawArgs: string): string | undefined {
  if (!/\.LENGTHUNIT\./i.test(rawArgs)) return undefined;
  if (!/\.METRE\./i.test(rawArgs)) return undefined;
  const prefix = /\.(MILLI|CENTI|DECI|KILO)\./i.exec(rawArgs)?.[1]?.toUpperCase();
  if (!prefix) return "m";
  return SI_PREFIX_MAP.get(prefix) ?? "m";
}
