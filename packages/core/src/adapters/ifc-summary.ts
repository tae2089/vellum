import { documentWarnings } from "../document-warnings.js";
import type { IfcDocument, IfcParseOptions } from "./ifc-parser.js";
import { parseIfcStepDocument } from "./ifc-parser.js";
import { IFC_PLACEMENT_DEPTH_WARNING } from "./ifc-placement.js";
import { IFC_VALUE_TRUNCATED_WARNING } from "./ifc-text.js";

/** SDK-defined IFC element types included in shareable summaries (#1246). */
export const IFC_SUMMARY_ELEMENT_TYPES = [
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
] as const;

export type IfcSummaryElementType = (typeof IFC_SUMMARY_ELEMENT_TYPES)[number];

export const IFC_SUMMARY_ELEMENT_TYPE_SET: ReadonlySet<string> = new Set(IFC_SUMMARY_ELEMENT_TYPES);

export type IfcElementCounts = Record<IfcSummaryElementType, number>;

export type IfcParseStatus = "complete" | "partial";

/**
 * Project-info-free IFC model summary safe to share externally (#1246).
 * Never includes filenames, project/element names, GUIDs/IDs, positions,
 * property values, raw STEP text, or warning messages.
 */
export interface IfcModelSummary {
  /** Explicitly states that counts cover only entities read by the SDK parser. */
  readonly scope: "parsed-entities-only";
  /** Distinguishes complete parses from interrupted, truncated, or depth-capped parses. */
  readonly parseStatus: IfcParseStatus;
  /** Element counts keyed strictly by SDK-defined BIM types. */
  readonly countsByType: IfcElementCounts;
  /** Total count of classified SDK-defined elements (`sum(countsByType)`). */
  readonly totalCounted: number;
  /** Count of encountered entities that could not be classified into an SDK-defined type. */
  readonly unclassified: number;
}

function createZeroCounts(): IfcElementCounts {
  const counts: Partial<IfcElementCounts> = {};
  for (const type of IFC_SUMMARY_ELEMENT_TYPES) counts[type] = 0;
  return counts as IfcElementCounts;
}

function isSummaryElementType(type: string): type is IfcSummaryElementType {
  return IFC_SUMMARY_ELEMENT_TYPE_SET.has(type);
}

function inferParseStatus(doc: IfcDocument): IfcParseStatus {
  if (doc.parseStatus === "complete" || doc.parseStatus === "partial") return doc.parseStatus;
  const warnings = doc.warnings;
  if (!warnings?.length) return "complete";
  const isPartial = warnings.some(
    (w) =>
      w === documentWarnings.ifcEntity ||
      w === IFC_VALUE_TRUNCATED_WARNING ||
      w === IFC_PLACEMENT_DEPTH_WARNING,
  );
  return isPartial ? "partial" : "complete";
}

/**
 * Builds a privacy-safe, project-info-free summary of an already parsed {@link IfcDocument} (#1246).
 * Existing detailed document queries remain unchanged.
 */
export function summarizeIfcDocument(doc: IfcDocument): IfcModelSummary {
  const countsByType = createZeroCounts();
  let totalCounted = 0;
  let unclassified = doc.unclassifiedCount ?? 0;

  for (const entity of doc.entities) {
    const normalized = entity.type.toUpperCase();
    if (isSummaryElementType(normalized)) {
      countsByType[normalized] += 1;
      totalCounted += 1;
    } else {
      unclassified += 1;
    }
  }

  return {
    scope: "parsed-entities-only",
    parseStatus: inferParseStatus(doc),
    countsByType,
    totalCounted,
    unclassified,
  };
}

/**
 * Parses an IFC STEP text document and returns only its project-info-free summary (#1246).
 */
export function summarizeIfcStepText(text: string, options?: IfcParseOptions): IfcModelSummary {
  return summarizeIfcDocument(parseIfcStepDocument(text, options));
}
