import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import {
  type IfcPlacementMaps,
  ingestPlacementLine,
  parseIfcLengthUnit,
  parseStepRefs,
  resolvePlacementCoord,
} from "./ifc-placement.js";

export const MAX_IFC_BYTES = 20 * 1024 * 1024;
export const MAX_IFC_ENTITIES = 200_000;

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
  lengthUnit?: string;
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
  return unescaped
    .replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_m, hex: string) => {
      let out = "";
      for (let i = 0; i + 3 < hex.length; i += 4) {
        const code = Number.parseInt(hex.slice(i, i + 4), 16);
        if (Number.isFinite(code)) out += String.fromCharCode(code);
      }
      return out;
    })
    .replace(/\\X\\([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}

function findMatchingParenQuoteAware(text: string, openIdx: number): number {
  let j = openIdx + 1;
  let depth = 1;
  let inQuote = false;
  while (j < text.length && depth > 0) {
    const ch = text[j];
    if (inQuote) {
      if (ch === "'" && text[j + 1] === "'") j += 1;
      else if (ch === "'") inQuote = false;
    } else if (ch === "'") inQuote = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    j += 1;
  }
  return depth === 0 ? j : -1;
}

function extractPropertySingleValue(rawArgs: string): string {
  const match = /IFC[A-Z0-9_]+\s*\(/.exec(rawArgs);
  if (!match) return "";
  const openIdx = match.index + match[0].length - 1;
  const endIdx = findMatchingParenQuoteAware(rawArgs, openIdx);
  if (endIdx < 0) return "";
  const inner = rawArgs.slice(openIdx + 1, endIdx - 1).trim();
  if (inner.startsWith("'") && inner.endsWith("'") && inner.length >= 2) {
    return decodeStepString(inner.slice(1, -1));
  }
  return decodeStepString(inner);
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
  "IFCSIUNIT",
  "IFCUNITASSIGNMENT",
]);

// Keep useful counts for known schema names without echoing arbitrary STEP identifiers.
const DIAGNOSTIC_TYPES = new Set([
  "IFCROOF",
  "IFCSTAIR",
  "IFCSTAIRFLIGHT",
  "IFCRAILING",
  "IFCRAMP",
  "IFCRAMPFLIGHT",
  "IFCCURTAINWALL",
  "IFCFURNISHINGELEMENT",
  "IFCBUILDINGELEMENTPROXY",
  "IFCFOOTING",
  "IFCPILE",
]);

function ingestIfcLine(
  id: number,
  type: string,
  rawArgs: string,
  doc: IfcDocument,
  maps: IfcPlacementMaps,
): void {
  if (ingestPlacementLine(id, type, rawArgs, maps)) return;
  if (type === "IFCSIUNIT") {
    const unit = parseIfcLengthUnit(rawArgs);
    if (unit) doc.lengthUnit = unit;
    return;
  }
  if (type === "IFCPROPERTYSINGLEVALUE") {
    const name = extractStepStrings(rawArgs)[0] ?? `prop_${id}`;
    const value = extractPropertySingleValue(rawArgs);
    doc.properties.push({ name, value });
  } else if (type === "IFCRELAGGREGATES" || type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
    const rel = parseRelationArgs(type, rawArgs);
    if (rel) doc.relations.push(rel);
  } else if (BIM_TYPES.has(type)) {
    doc.entities.push({ id, type, name: readEntityName(rawArgs) || `${type}#${id}`, rawArgs });
  } else if (!PLACEMENT_SKIP_TYPES.has(type)) {
    const label = DIAGNOSTIC_TYPES.has(type) ? type : "";
    maps.unsupportedCounts.set(label, (maps.unsupportedCounts.get(label) ?? 0) + 1);
  }
}

function skipWs(text: string, idx: number): number {
  let i = idx;
  while (i < text.length && text.charCodeAt(i) <= 32) i += 1;
  return i;
}

function readStepHeader(
  text: string,
  hashIdx: number,
): { id: number; type: string; argsStart: number } | "incomplete" | null {
  const len = text.length;
  let i = hashIdx + 1;
  let id = 0;
  while (i < len && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) {
    id = id * 10 + (text.charCodeAt(i) - 48);
    i += 1;
  }
  if (i === hashIdx + 1) return null;
  i = skipWs(text, i);
  if (text[i] !== "=") return null;
  i = skipWs(text, i + 1);
  const typeStart = i;
  while (i < len && /[A-Za-z0-9_]/.test(text[i] ?? "")) i += 1;
  const type = text.slice(typeStart, i).toUpperCase();
  i = skipWs(text, i);
  if (i === len || (type && text[i] !== "(")) return "incomplete";
  if (!type) return null;
  return { id, type, argsStart: i + 1 };
}

function scanIfcStatements(
  text: string,
  onStatement: (id: number, type: string, rawArgs: string) => void,
): boolean {
  let pos = 0;
  let count = 0;
  let complete = true;
  while (pos < text.length) {
    const hashIdx = text.indexOf("#", pos);
    if (hashIdx < 0) break;
    const header = readStepHeader(text, hashIdx);
    if (!header || header === "incomplete") {
      if (header === "incomplete") complete = false;
      pos = hashIdx + 1;
      continue;
    }
    const end = findMatchingParenQuoteAware(text, header.argsStart - 1);
    if (end < 0) return false;
    count += 1;
    if (count > MAX_IFC_ENTITIES) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `IFC entity count exceeds limit (${MAX_IFC_ENTITIES}).`,
      );
    }
    onStatement(
      header.id,
      header.type,
      text.slice(header.argsStart, end - 1).replace(/\r?\n/g, " "),
    );
    pos = end;
  }
  return complete;
}

/** Parses an IFC STEP (`ISO-10303-21`) text document in linear time with size/entity limits (#830, #864). */
export function parseIfcStepDocument(text: string): IfcDocument {
  if (text.length > MAX_IFC_BYTES) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `IFC document size (${text.length} chars) exceeds limit (${MAX_IFC_BYTES}).`,
    );
  }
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
    directions: new Map(),
    axisPlacements: new Map(),
    localPlacements: new Map(),
    unsupportedCounts: new Map(),
  };
  const complete = scanIfcStatements(text, (id, type, rawArgs) => {
    ingestIfcLine(id, type, rawArgs, doc, maps);
  });
  for (const ent of doc.entities) {
    const hit = parseStepRefs(ent.rawArgs)
      .map((r) => resolvePlacementCoord(r, maps))
      .find((p) => p !== undefined);
    if (hit) ent.point = hit;
  }
  const warnings: string[] = complete ? [] : [documentWarnings.ifcEntity];
  for (const [type, count] of maps.unsupportedCounts) {
    warnings.push(
      type ? `Unsupported IFC entity ${type}: ${count}` : `Unsupported IFC entity: ${count}`,
    );
  }
  if (warnings.length) doc.warnings = warnings;
  return doc;
}
