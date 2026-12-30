import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import {
  createIfcPlacementCache,
  createIfcUnitMaps,
  IFC_PLACEMENT_DEPTH_WARNING,
  IFC_UNKNOWN_UNIT_WARNING,
  type IfcPlacementMaps,
  type IfcPlacementResolutionStats,
  ingestPlacementLine,
  ingestUnitLine,
  MAX_IFC_PLACEMENT_DEPTH,
  parseStepRefs,
  resolveIfcLengthUnit,
  resolvePlacementCoord,
} from "./ifc-placement.js";
import {
  extractStepArg,
  scanStepStatements,
  stripStepComments,
  unwrapStepQuotedString,
} from "./ifc-step-scan.js";
import {
  IFC_SUMMARY_ELEMENT_TYPE_SET,
  type IfcElementCounts,
  type IfcModelSummary,
  type IfcParseStatus,
  type IfcSummaryElementType,
  summarizeIfcDocument,
  summarizeIfcStepText,
} from "./ifc-summary.js";
import {
  collapseStepNewlines,
  decodeStepStringLinear,
  extractIfcHeaderValueWithStats,
  extractPropertySingleValueWithStats,
  findMatchingParenQuoteAware,
  IFC_CODE_PAGE_WARNING,
  IFC_VALUE_TRUNCATED_WARNING,
  MAX_IFC_HEADER_VALUE_CHARS,
  MAX_IFC_PROPERTY_VALUE_CHARS,
  truncateIfcString,
} from "./ifc-text.js";

export {
  IFC_CODE_PAGE_WARNING,
  IFC_PLACEMENT_DEPTH_WARNING,
  IFC_UNKNOWN_UNIT_WARNING,
  IFC_VALUE_TRUNCATED_WARNING,
  type IfcElementCounts,
  type IfcModelSummary,
  type IfcParseStatus,
  type IfcPlacementResolutionStats,
  type IfcSummaryElementType,
  MAX_IFC_HEADER_VALUE_CHARS,
  MAX_IFC_PLACEMENT_DEPTH,
  MAX_IFC_PROPERTY_VALUE_CHARS,
  summarizeIfcDocument,
  summarizeIfcStepText,
};

export const MAX_IFC_BYTES = 20 * 1024 * 1024;
export const MAX_IFC_ENTITIES = 200_000;

export interface IfcParseOptions {
  maxHeaderValueChars?: number;
  maxPropertyValueChars?: number;
  maxPlacementDepth?: number;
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
  parseStatus?: IfcParseStatus;
  unclassifiedCount?: number;
}

interface IfcParseState {
  truncatedValue: boolean;
  unsupportedCodePage: boolean;
  steps: number;
  maxHeaderChars: number;
  maxPropertyChars: number;
  maxPlacementDepth: number;
  onStep?: () => void;
}

const PRODUCT_NAME_ARG_INDEX = 2;
const PRODUCT_PLACEMENT_ARG_INDEX = 5;

function readEntityName(rawArgs: string, state: IfcParseState): string {
  const tick = () => {
    state.steps += 1;
    state.onStep?.();
  };
  const nameArg = extractStepArg(rawArgs, PRODUCT_NAME_ARG_INDEX, tick);
  if (!nameArg || nameArg === "$" || nameArg === "*") return "";
  const inner = unwrapStepQuotedString(nameArg);
  if (inner === undefined || inner.length === 0) return "";
  const decoded = decodeStepStringLinear(inner, tick, () => {
    state.unsupportedCodePage = true;
  });
  const capped = truncateIfcString(decoded, state.maxPropertyChars);
  if (capped.truncated) state.truncatedValue = true;
  return capped.value;
}

function extractEntityPlacementRef(type: string, rawArgs: string): number | undefined {
  if (type === "IFCPROJECT") return undefined;
  const placementArg = extractStepArg(rawArgs, PRODUCT_PLACEMENT_ARG_INDEX);
  if (!placementArg || placementArg === "$" || placementArg === "*") return undefined;
  return parseStepRefs(placementArg)[0];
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
  "IFCCONVERSIONBASEDUNIT",
  "IFCMEASUREWITHUNIT",
  "IFCDIMENSIONALEXPONENTS",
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
  const onCodePage = () => {
    state.unsupportedCodePage = true;
  };
  const nameToken = extractStepArg(rawArgs, 0, tick) ?? "";
  const name = unwrapStepQuotedString(nameToken);
  const rawName =
    name === undefined ? `prop_${id}` : decodeStepStringLinear(name, tick, onCodePage);
  const cappedName = truncateIfcString(rawName, state.maxPropertyChars);
  if (cappedName.truncated) state.truncatedValue = true;
  const valRes = extractPropertySingleValueWithStats(rawArgs, {
    maxChars: state.maxPropertyChars,
    onStep: state.onStep,
    onUnsupportedCodePage: onCodePage,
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
  unitMaps: ReturnType<typeof createIfcUnitMaps>,
  state: IfcParseState,
): void {
  if (ingestPlacementLine(id, type, rawArgs, maps)) return;
  if (ingestUnitLine(id, type, rawArgs, unitMaps, parseStepRefs)) return;
  if (type === "IFCPROPERTYSINGLEVALUE") {
    ingestPropertySingleValue(id, rawArgs, doc, state);
  } else if (type === "IFCRELAGGREGATES" || type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
    const rel = parseRelationArgs(type, rawArgs);
    if (rel) doc.relations.push(rel);
  } else if (IFC_SUMMARY_ELEMENT_TYPE_SET.has(type)) {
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

function collectIfcWarnings(
  complete: boolean,
  state: IfcParseState,
  depthExceeded: boolean,
  unitUnknown: boolean,
  unsupportedCounts: Map<string, number>,
): string[] {
  const warnings: string[] = complete ? [] : [documentWarnings.ifcEntity];
  if (state.truncatedValue) warnings.push(IFC_VALUE_TRUNCATED_WARNING);
  if (state.unsupportedCodePage) warnings.push(IFC_CODE_PAGE_WARNING);
  if (depthExceeded) warnings.push(IFC_PLACEMENT_DEPTH_WARNING);
  if (unitUnknown) warnings.push(IFC_UNKNOWN_UNIT_WARNING);
  for (const [type, count] of unsupportedCounts) {
    warnings.push(
      type ? `Unsupported IFC entity ${type}: ${count}` : `Unsupported IFC entity: ${count}`,
    );
  }
  return warnings;
}

/** Parses an IFC STEP text document with deterministic step count and placement cache stats (#1292, #1657). */
export function parseIfcStepDocumentWithStats(
  text: string,
  options?: IfcParseOptions,
): { doc: IfcDocument; steps: number; placementStats: IfcPlacementResolutionStats } {
  if (text.length > MAX_IFC_BYTES) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `IFC document size (${text.length} chars) exceeds limit (${MAX_IFC_BYTES}).`,
    );
  }
  const state: IfcParseState = {
    truncatedValue: false,
    unsupportedCodePage: false,
    steps: 0,
    maxHeaderChars: options?.maxHeaderValueChars ?? MAX_IFC_HEADER_VALUE_CHARS,
    maxPropertyChars: options?.maxPropertyValueChars ?? MAX_IFC_PROPERTY_VALUE_CHARS,
    maxPlacementDepth: options?.maxPlacementDepth ?? MAX_IFC_PLACEMENT_DEPTH,
    onStep: options?.onStep,
  };
  const stripped = stripStepComments(text, () => {
    state.steps += 1;
    state.onStep?.();
  });
  const source = stripped.text;
  const readHeader = (key: string): string => {
    const res = extractIfcHeaderValueWithStats(source, key, {
      maxChars: state.maxHeaderChars,
      onStep: state.onStep,
      onUnsupportedCodePage: () => {
        state.unsupportedCodePage = true;
      },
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
  const unitMaps = createIfcUnitMaps();
  const complete = stripAndScan(source, doc, maps, unitMaps, state) && stripped.closed;
  const placementCache = createIfcPlacementCache();
  for (const ent of doc.entities) {
    const ref = extractEntityPlacementRef(ent.type, ent.rawArgs);
    if (ref === undefined) continue;
    const hit = resolvePlacementCoord(ref, maps, {
      cache: placementCache,
      maxDepth: state.maxPlacementDepth,
    });
    if (hit) ent.point = hit;
  }
  const unitRes = resolveIfcLengthUnit(unitMaps);
  if (unitRes.unit) doc.lengthUnit = unitRes.unit;
  doc.unclassifiedCount = [...maps.unsupportedCounts.values()].reduce((a, b) => a + b, 0);
  doc.parseStatus =
    !complete || state.truncatedValue || placementCache.stats.depthExceeded
      ? "partial"
      : "complete";
  const warnings = collectIfcWarnings(
    complete,
    state,
    placementCache.stats.depthExceeded,
    unitRes.unknown,
    maps.unsupportedCounts,
  );
  if (warnings.length) doc.warnings = warnings;
  return { doc, steps: state.steps, placementStats: placementCache.stats };
}

function stripAndScan(
  source: string,
  doc: IfcDocument,
  maps: IfcPlacementMaps,
  unitMaps: ReturnType<typeof createIfcUnitMaps>,
  state: IfcParseState,
): boolean {
  return scanStepStatements(
    source,
    MAX_IFC_ENTITIES,
    findMatchingParenQuoteAware,
    collapseStepNewlines,
    (id, type, rawArgs) => {
      ingestIfcLine(id, type, rawArgs, doc, maps, unitMaps, state);
    },
    () => {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `IFC entity count exceeds limit (${MAX_IFC_ENTITIES}).`,
      );
    },
  );
}

/** Parses an IFC STEP (`ISO-10303-21`) text document in linear time with size/entity limits (#830, #864, #1657). */
export function parseIfcStepDocument(text: string, options?: IfcParseOptions): IfcDocument {
  return parseIfcStepDocumentWithStats(text, options).doc;
}
