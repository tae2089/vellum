export interface IfcEntity {
  id: number;
  type: string;
  name: string;
  rawArgs: string;
  point?: readonly [number, number];
}

export interface IfcRelation {
  type: string;
  parentId: number;
  childIds: number[];
}

export interface IfcProperty {
  name: string;
  value: string;
}

export interface IfcDocument {
  schema: string;
  description: string;
  fileName: string;
  entities: IfcEntity[];
  relations: IfcRelation[];
  properties: IfcProperty[];
  warnings?: string[];
}

const BIM_TYPES = new Set([
  "IFCPROJECT",
  "IFCSITE",
  "IFCBUILDING",
  "IFCBUILDINGSTOREY",
  "IFCWALL",
  "IFCWALLSTANDARDCASE",
  "IFCSLAB",
  "IFCCOLUMN",
  "IFCBEAM",
  "IFCDOOR",
  "IFCWINDOW",
  "IFCSPACE",
]);

function decodeStepString(raw: string): string {
  const unescaped = raw.replaceAll("''", "'");
  return unescaped.replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_m, hex: string) => {
    let out = "";
    for (let i = 0; i + 3 < hex.length; i += 4) {
      const code = Number.parseInt(hex.slice(i, i + 4), 16);
      if (Number.isFinite(code)) out += String.fromCharCode(code);
    }
    return out;
  });
}

function extractStepStrings(rawArgs: string): string[] {
  const strings: string[] = [];
  let i = 0;
  while (i < rawArgs.length) {
    if (rawArgs[i] !== "'") {
      i += 1;
      continue;
    }
    let j = i + 1;
    let buf = "";
    while (j < rawArgs.length) {
      if (rawArgs[j] === "'" && rawArgs[j + 1] === "'") {
        buf += "'";
        j += 2;
        continue;
      }
      if (rawArgs[j] === "'") break;
      buf += rawArgs[j] ?? "";
      j += 1;
    }
    strings.push(decodeStepString(buf));
    i = j + 1;
  }
  return strings;
}

function extractHeaderValue(text: string, key: string): string {
  const raw = new RegExp(`${key}\\s*\\(([^;]+)\\)`, "i").exec(text)?.[1] ?? "";
  return extractStepStrings(raw)[0] ?? raw.trim();
}

function parseStepRefs(arg: string): number[] {
  return [...arg.matchAll(/#(\d+)/g)].map((m) => Number.parseInt(m[1] ?? "0", 10));
}

function parseCartesianPoint(rawArgs: string): readonly [number, number] | undefined {
  const inner = /\(([-\d.eE+\s,]+)\)/.exec(rawArgs)?.[1];
  if (!inner) return undefined;
  const nums = inner.split(",").map((s) => Number.parseFloat(s.trim()));
  return nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])
    ? [nums[0] ?? 0, nums[1] ?? 0]
    : undefined;
}

function readEntityName(rawArgs: string): string {
  const strings = extractStepStrings(rawArgs);
  return strings[1] ?? strings[0] ?? "";
}

function parseRelationArgs(type: string, rawArgs: string): IfcRelation | null {
  const listMatch = /\((#[0-9,\s#]+)\)\s*,\s*#(\d+)/.exec(rawArgs);
  if (listMatch?.[1] && listMatch[2]) {
    return {
      type,
      childIds: parseStepRefs(listMatch[1]),
      parentId: Number.parseInt(listMatch[2], 10),
    };
  }
  const aggMatch = /#(\d+)\s*,\s*\((#[0-9,\s#]+)\)/.exec(rawArgs);
  if (aggMatch?.[1] && aggMatch[2]) {
    return {
      type,
      parentId: Number.parseInt(aggMatch[1], 10),
      childIds: parseStepRefs(aggMatch[2]),
    };
  }
  return null;
}

interface IfcPlacementMaps {
  points: Map<number, readonly [number, number]>;
  axisPlacements: Map<number, number>;
  localPlacements: Map<number, { parentId: number | null; axisId: number | null }>;
  unsupportedCounts: Map<string, number>;
}

const PLACEMENT_SKIP_TYPES = new Set([
  "IFCCARTESIANPOINT",
  "IFCAXIS2PLACEMENT2D",
  "IFCAXIS2PLACEMENT3D",
  "IFCLOCALPLACEMENT",
  "IFCPROPERTYSINGLEVALUE",
  "IFCRELAGGREGATES",
  "IFCRELCONTAINEDINSPATIALSTRUCTURE",
  "IFCDIRECTION",
  "IFCPRODUCTDEFINITIONSHAPE",
  "IFCSHAPEREPRESENTATION",
]);

function resolvePlacementCoord(
  id: number,
  maps: IfcPlacementMaps,
  visited = new Set<number>(),
): readonly [number, number] | undefined {
  if (visited.has(id)) return undefined;
  visited.add(id);
  const directPt = maps.points.get(id);
  if (directPt) return directPt;
  const axisPt = maps.axisPlacements.get(id);
  if (axisPt !== undefined) return maps.points.get(axisPt);
  const local = maps.localPlacements.get(id);
  if (!local) return undefined;
  const own =
    local.axisId !== null ? (resolvePlacementCoord(local.axisId, maps, visited) ?? [0, 0]) : [0, 0];
  const parent =
    local.parentId !== null
      ? (resolvePlacementCoord(local.parentId, maps, visited) ?? [0, 0])
      : [0, 0];
  return [parent[0] + own[0], parent[1] + own[1]];
}

function ingestPlacementLine(
  id: number,
  type: string,
  rawArgs: string,
  maps: IfcPlacementMaps,
): boolean {
  if (type === "IFCCARTESIANPOINT") {
    const pt = parseCartesianPoint(rawArgs);
    if (pt) maps.points.set(id, pt);
    return true;
  }
  if (type === "IFCAXIS2PLACEMENT3D" || type === "IFCAXIS2PLACEMENT2D") {
    const ref = parseStepRefs(rawArgs)[0];
    if (ref !== undefined) maps.axisPlacements.set(id, ref);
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

function ingestIfcLine(
  id: number,
  type: string,
  rawArgs: string,
  doc: IfcDocument,
  maps: IfcPlacementMaps,
): void {
  if (ingestPlacementLine(id, type, rawArgs, maps)) return;
  if (type === "IFCPROPERTYSINGLEVALUE") {
    const name = extractStepStrings(rawArgs)[0] ?? `prop_${id}`;
    const value = (/IFC[A-Z]+\(([^)]+)\)/.exec(rawArgs)?.[1] ?? "").replaceAll("'", "").trim();
    doc.properties.push({ name, value });
  } else if (type === "IFCRELAGGREGATES" || type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
    const rel = parseRelationArgs(type, rawArgs);
    if (rel) doc.relations.push(rel);
  } else if (BIM_TYPES.has(type)) {
    doc.entities.push({ id, type, name: readEntityName(rawArgs) || `${type}#${id}`, rawArgs });
  } else if (!PLACEMENT_SKIP_TYPES.has(type)) {
    maps.unsupportedCounts.set(type, (maps.unsupportedCounts.get(type) ?? 0) + 1);
  }
}

/** Parses an IFC STEP (`ISO-10303-21`) text document with `\X2\` decoding, multi-line records, and placement chains (#830). */
export function parseIfcStepDocument(text: string): IfcDocument {
  const doc: IfcDocument = {
    schema: extractHeaderValue(text, "FILE_SCHEMA"),
    description: extractHeaderValue(text, "FILE_DESCRIPTION"),
    fileName: extractHeaderValue(text, "FILE_NAME"),
    entities: [],
    relations: [],
    properties: [],
  };
  const maps: IfcPlacementMaps = {
    points: new Map(),
    axisPlacements: new Map(),
    localPlacements: new Map(),
    unsupportedCounts: new Map(),
  };
  const stmtRe = /#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*?)\)\s*;/g;
  let match = stmtRe.exec(text);
  while (match !== null) {
    ingestIfcLine(
      Number.parseInt(match[1] ?? "0", 10),
      (match[2] ?? "").toUpperCase(),
      (match[3] ?? "").replace(/\r?\n/g, " "),
      doc,
      maps,
    );
    match = stmtRe.exec(text);
  }
  for (const ent of doc.entities) {
    const hit = parseStepRefs(ent.rawArgs)
      .map((r) => resolvePlacementCoord(r, maps))
      .find((p) => p !== undefined);
    if (hit) ent.point = hit;
  }
  if (maps.unsupportedCounts.size > 0) {
    doc.warnings = [...maps.unsupportedCounts.entries()].map(
      ([t, c]) => `Unsupported IFC entity ${t}: ${c}`,
    );
  }
  return doc;
}
