import { extractStepArg, unwrapStepQuotedString } from "./ifc-step-scan.js";

/** Privacy-safe warning emitted when IFC length units cannot be determined (#1660). */
export const IFC_UNKNOWN_UNIT_WARNING =
  "The IFC length unit could not be determined; scale bar measurements are hidden.";

const SI_PREFIX_MAP = new Map<string, string>([
  ["MILLI", "mm"],
  ["CENTI", "cm"],
  ["DECI", "dm"],
  ["KILO", "km"],
  ["MICRO", "µm"],
]);

const CONVERSION_LENGTH_UNIT_MAP = new Map<string, string>([
  ["FOOT", "ft"],
  ["FEET", "ft"],
  ["FT", "ft"],
  ["US SURVEY FOOT", "ft"],
  ["INCH", "in"],
  ["INCHES", "in"],
  ["IN", "in"],
  ["YARD", "yd"],
  ["YARDS", "yd"],
  ["YD", "yd"],
  ["MILE", "mi"],
  ["MILES", "mi"],
  ["MI", "mi"],
  ["MILLIMETRE", "mm"],
  ["MILLIMETER", "mm"],
  ["CENTIMETRE", "cm"],
  ["CENTIMETER", "cm"],
  ["METRE", "m"],
  ["METER", "m"],
]);

/** Parses `IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)` into a display length unit label (#1495, #1660). */
export function parseIfcLengthUnit(rawArgs: string): string | undefined {
  const unitType = extractStepArg(rawArgs, 1);
  if (!unitType || !/\.LENGTHUNIT\./i.test(unitType)) return undefined;
  const unitName = extractStepArg(rawArgs, 3);
  if (!unitName || !/\.METRE\./i.test(unitName)) return undefined;
  const prefixArg = extractStepArg(rawArgs, 2);
  if (!prefixArg || prefixArg === "$" || prefixArg === "*") return "m";
  const prefix = /^\.([A-Z]+)\.$/i.exec(prefixArg)?.[1]?.toUpperCase();
  if (!prefix) return undefined;
  return SI_PREFIX_MAP.get(prefix);
}

function parseConversionLengthUnit(rawArgs: string): { isLength: boolean; unit?: string } {
  const unitType = extractStepArg(rawArgs, 1);
  if (!unitType || !/\.LENGTHUNIT\./i.test(unitType)) return { isLength: false };
  const nameArg = extractStepArg(rawArgs, 2);
  const rawName = nameArg ? unwrapStepQuotedString(nameArg) : undefined;
  const key = rawName?.trim().toUpperCase();
  if (!key) return { isLength: true, unit: undefined };
  return { isLength: true, unit: CONVERSION_LENGTH_UNIT_MAP.get(key) };
}

export interface IfcUnitEntry {
  kind: "si" | "conversion";
  isLength: boolean;
  unit?: string;
}

export interface IfcUnitMaps {
  projectUnitAssignmentId: number | null;
  unitAssignments: Map<number, number[]>;
  units: Map<number, IfcUnitEntry>;
}

export function createIfcUnitMaps(): IfcUnitMaps {
  return {
    projectUnitAssignmentId: null,
    unitAssignments: new Map(),
    units: new Map(),
  };
}

/** Ingests unit-related STEP records (`IFCUNITASSIGNMENT`, `IFCSIUNIT`, `IFCCONVERSIONBASEDUNIT`, `IFCPROJECT`). */
export function ingestUnitLine(
  id: number,
  type: string,
  rawArgs: string,
  unitMaps: IfcUnitMaps,
  parseRefs: (arg: string) => number[],
): boolean {
  if (type === "IFCSIUNIT") {
    const unitType = extractStepArg(rawArgs, 1);
    const isLength = Boolean(unitType && /\.LENGTHUNIT\./i.test(unitType));
    unitMaps.units.set(id, {
      kind: "si",
      isLength,
      unit: isLength ? parseIfcLengthUnit(rawArgs) : undefined,
    });
    return true;
  }
  if (type === "IFCCONVERSIONBASEDUNIT") {
    const parsed = parseConversionLengthUnit(rawArgs);
    unitMaps.units.set(id, { kind: "conversion", isLength: parsed.isLength, unit: parsed.unit });
    return true;
  }
  if (type === "IFCUNITASSIGNMENT") {
    const refs = parseRefs(extractStepArg(rawArgs, 0) ?? "");
    unitMaps.unitAssignments.set(id, refs);
    return true;
  }
  if (type === "IFCPROJECT") {
    const refArg = extractStepArg(rawArgs, 8);
    if (refArg && refArg !== "$" && refArg !== "*") {
      const ref = parseRefs(refArg)[0];
      if (ref !== undefined) unitMaps.projectUnitAssignmentId = ref;
    }
  }
  return false;
}

/**
 * Resolves the model's display length unit using `IFCUNITASSIGNMENT` first (#1660).
 * Falls back to standalone `IFCSIUNIT` only when no `IFCUNITASSIGNMENT` or conversion unit exists.
 */
export function resolveIfcLengthUnit(unitMaps: IfcUnitMaps): {
  unit: string | undefined;
  unknown: boolean;
} {
  if (unitMaps.unitAssignments.size > 0) {
    const preferred =
      unitMaps.projectUnitAssignmentId !== null
        ? unitMaps.unitAssignments.get(unitMaps.projectUnitAssignmentId)
        : undefined;
    const assignedIds = preferred ?? unitMaps.unitAssignments.values().next().value ?? [];
    for (const uid of assignedIds) {
      const entry = unitMaps.units.get(uid);
      if (entry?.isLength) return { unit: entry.unit, unknown: entry.unit === undefined };
    }
    return { unit: undefined, unknown: true };
  }

  let fallbackSi: string | undefined;
  let hasConversionLength = false;
  for (const entry of unitMaps.units.values()) {
    if (!entry.isLength) continue;
    if (entry.kind === "conversion") hasConversionLength = true;
    else if (entry.unit) fallbackSi = entry.unit;
  }
  if (hasConversionLength) return { unit: undefined, unknown: true };
  return { unit: fallbackSi, unknown: false };
}
