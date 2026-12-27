import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import {
  type IfcPlacementMaps,
  ingestPlacementLine,
  parseIfcLengthUnit,
  parseStepRefs,
  resolvePlacementCoord,
} from "./ifc-placement.js";
import {
  collapseStepNewlines,
  extractIfcHeaderValueWithStats,
  extractPropertySingleValueWithStats,
  extractStepStringsLinear,
  findMatchingParenQuoteAware,
  IFC_VALUE_TRUNCATED_WARNING,
  MAX_IFC_HEADER_VALUE_CHARS,
  MAX_IFC_PROPERTY_VALUE_CHARS,
  truncateIfcString,
} from "./ifc-text.js";

export { IFC_VALUE_TRUNCATED_WARNING, MAX_IFC_HEADER_VALUE_CHARS, MAX_IFC_PROPERTY_VALUE_CHARS };
export const MAX_IFC_BYTES = 20 * 1024 * 1024;
export const MAX_IFC_ENTITIES = 200_000;

export interface IfcParseOptions {
  maxHeaderValueChars?: number;
  maxPropertyValueChars?: number;
  onStep?: () => void;
}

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

interface IfcParseState {
  truncatedValue: boolean;
  steps: number;
  maxHeaderChars: number;
  maxPropertyChars: number;
  onStep?: () => void;
}

function readEntityName(rawArgs: string, state: IfcParseState): string {
  const strings = extractStepStringsLinear(rawArgs, () => {
    state.steps += 1;
    state.onStep?.();
  });
  const raw = strings[1] ?? strings[0] ?? "";
  const capped = truncateIfcString(raw, state.maxPropertyChars);
  if (capped.truncated) state.truncatedValue = true;
  return capped.value;
}

function parseRelationArgs(type: string, rawArgs: string): IfcRelation | null {
  const openIdx = rawArgs.indexOf("(");
  if (openIdx < 0) return null;
  const endIdx = findMatchingParenQuoteAware(rawArgs, openIdx);
  if (endIdx < 0) return null;
  const childIds = parseStepRefs(rawArgs.slice(openIdx + 1, endIdx - 1));
  if (childIds.length === 0) return null;
  const beforeRefs = parseStepRefs(rawArgs.slice(0, openIdx));
  const afterRefs = parseStepRefs(rawArgs.slice(endIdx));
  const parentId = afterRefs[0] ?? beforeRefs[beforeRefs.length - 1];
  if (parentId === undefined) return null;
  return { type, parentId, childIds };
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

function ingestPropertySingleValue(
  id: number,
  rawArgs: string,
  doc: IfcDocument,
  state: IfcParseState,
): void {
  const tick = () => {
    state.steps += 1;
    state.onStep?.();
  };
  const rawName = extractStepStringsLinear(rawArgs, tick)[0] ?? `prop_${id}`;
  const cappedName = truncateIfcString(rawName, state.maxPropertyChars);
  if (cappedName.truncated) state.truncatedValue = true;
  const valRes = extractPropertySingleValueWithStats(rawArgs, {
    maxChars: state.maxPropertyChars,
    onStep: state.onStep,
  });
  state.steps += valRes.steps;
  if (valRes.truncated) state.truncatedValue = true;
  doc.properties.push({ name: cappedName.value, value: valRes.value });
}

function ingestIfcLine(
  id: number,
  type: string,
  rawArgs: string,
  doc: IfcDocument,
  maps: IfcPlacementMaps,
  state: IfcParseState,
): void {
  if (ingestPlacementLine(id, type, rawArgs, maps)) return;
  if (type === "IFCSIUNIT") {
    const unit = parseIfcLengthUnit(rawArgs);
    if (unit) doc.lengthUnit = unit;
    return;
  }
  if (type === "IFCPROPERTYSINGLEVALUE") {
    ingestPropertySingleValue(id, rawArgs, doc, state);
  } else if (type === "IFCRELAGGREGATES" || type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
    const rel = parseRelationArgs(type, rawArgs);
    if (rel) doc.relations.push(rel);
  } else if (BIM_TYPES.has(type)) {
    doc.entities.push({
      id,
      type,
      name: readEntityName(rawArgs, state) || `${type}#${id}`,
      rawArgs,
    });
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
      collapseStepNewlines(text.slice(header.argsStart, end - 1)),
    );
    pos = end;
  }
  return complete;
}

/** Parses an IFC STEP text document with deterministic step count for linearity verification (#1657). */
export function parseIfcStepDocumentWithStats(
  text: string,
  options?: IfcParseOptions,
): { doc: IfcDocument; steps: number } {
  if (text.length > MAX_IFC_BYTES) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `IFC document size (${text.length} chars) exceeds limit (${MAX_IFC_BYTES}).`,
    );
  }
  const state: IfcParseState = {
    truncatedValue: false,
    steps: 0,
    maxHeaderChars: options?.maxHeaderValueChars ?? MAX_IFC_HEADER_VALUE_CHARS,
    maxPropertyChars: options?.maxPropertyValueChars ?? MAX_IFC_PROPERTY_VALUE_CHARS,
    onStep: options?.onStep,
  };
  const readHeader = (key: string): string => {
    const res = extractIfcHeaderValueWithStats(text, key, {
      maxChars: state.maxHeaderChars,
      onStep: state.onStep,
    });
    state.steps += res.steps;
    if (res.truncated) state.truncatedValue = true;
    return res.value;
  };
  const doc: IfcDocument = {
    schema: readHeader("FILE_SCHEMA"),
    description: readHeader("FILE_DESCRIPTION"),
    fileName: readHeader("FILE_NAME"),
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
    ingestIfcLine(id, type, rawArgs, doc, maps, state);
  });
  for (const ent of doc.entities) {
    const hit = parseStepRefs(ent.rawArgs)
      .map((r) => resolvePlacementCoord(r, maps))
      .find((p) => p !== undefined);
    if (hit) ent.point = hit;
  }
  const warnings: string[] = complete ? [] : [documentWarnings.ifcEntity];
  if (state.truncatedValue) warnings.push(IFC_VALUE_TRUNCATED_WARNING);
  for (const [type, count] of maps.unsupportedCounts) {
    warnings.push(
      type ? `Unsupported IFC entity ${type}: ${count}` : `Unsupported IFC entity: ${count}`,
    );
  }
  if (warnings.length) doc.warnings = warnings;
  return { doc, steps: state.steps };
}

/** Parses an IFC STEP (`ISO-10303-21`) text document in linear time with size/entity limits (#830, #864, #1657). */
export function parseIfcStepDocument(text: string, options?: IfcParseOptions): IfcDocument {
  return parseIfcStepDocumentWithStats(text, options).doc;
}
