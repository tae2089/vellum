import { IFC_SUMMARY_ELEMENT_TYPE_SET } from "./ifc-summary.js";

export function classifyIfcEntityType(type: string) {
  switch (type) {
    case "IFCCARTESIANPOINT":
    case "IFCAXIS2PLACEMENT2D":
    case "IFCAXIS2PLACEMENT3D":
    case "IFCLOCALPLACEMENT":
    case "IFCDIRECTION":
      return "placement";
    case "IFCSIUNIT":
    case "IFCCONVERSIONBASEDUNIT":
    case "IFCUNITASSIGNMENT":
      return "unit";
    case "IFCPROPERTYSINGLEVALUE":
      return "property";
    case "IFCRELAGGREGATES":
    case "IFCRELCONTAINEDINSPATIALSTRUCTURE":
      return "relation";
    case "IFCPRODUCTDEFINITIONSHAPE":
    case "IFCSHAPEREPRESENTATION":
    case "IFCMEASUREWITHUNIT":
    case "IFCDIMENSIONALEXPONENTS":
      return "ignored";
    default:
      return IFC_SUMMARY_ELEMENT_TYPE_SET.has(type) ? "entity" : "unsupported";
  }
}

// Count known schema names separately without echoing arbitrary STEP identifiers.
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

export function countUnsupportedIfcEntity(counts: Map<string, number>, type: string): void {
  const label = DIAGNOSTIC_TYPES.has(type) ? type : "";
  counts.set(label, (counts.get(label) ?? 0) + 1);
}

export function describeUnsupportedIfcEntities(counts: ReadonlyMap<string, number>) {
  let count = 0;
  const warnings: string[] = [];
  for (const [type, occurrences] of counts) {
    count += occurrences;
    warnings.push(
      type
        ? `Unsupported IFC entity ${type}: ${occurrences}`
        : `Unsupported IFC entity: ${occurrences}`,
    );
  }
  return { count, warnings };
}
