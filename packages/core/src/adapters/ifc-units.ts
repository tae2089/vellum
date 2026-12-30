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
  /** Undefined means omitted; null means explicitly invalid or conflicting. */
  projectUnitAssignmentId: number | null | undefined;
  unitAssignments: Map<number, number[]>;
  units: Map<number, IfcUnitEntry>;
}

export function createIfcUnitMaps(): IfcUnitMaps {
  return {
    projectUnitAssignmentId: undefined,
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
  if (type !== "IFCPROJECT") return false;
  const refArg = extractStepArg(rawArgs, 8);
  if (!refArg || refArg === "$" || refArg === "*") return false;
  const ref = /^#\d+$/.test(refArg) ? parseRefs(refArg)[0] : undefined;
  const previous = unitMaps.projectUnitAssignmentId;
  unitMaps.projectUnitAssignmentId =
    previous === undefined || previous === ref ? (ref ?? null) : null;
  return false;
}

type IfcLengthUnit = { unit: string | undefined; unknown: boolean };

const UNKNOWN_LENGTH_UNIT: IfcLengthUnit = { unit: undefined, unknown: true };

function resolveAssignedLengthUnit(
  assignments: Iterable<readonly number[]>,
  units: ReadonlyMap<number, IfcUnitEntry>,
): IfcLengthUnit {
  let unit: string | undefined;
  for (const ids of assignments) {
    for (const id of ids) {
      const entry = units.get(id);
      if (!entry?.isLength) continue;
      if (entry.unit === undefined || (unit !== undefined && unit !== entry.unit))
        return UNKNOWN_LENGTH_UNIT;
      unit = entry.unit;
    }
  }
  return unit === undefined ? UNKNOWN_LENGTH_UNIT : { unit, unknown: false };
}

/** Resolves the project assignment or a consistent fallback length unit when omitted (#1660). */
export function resolveIfcLengthUnit(unitMaps: IfcUnitMaps): IfcLengthUnit {
  const { projectUnitAssignmentId, unitAssignments, units } = unitMaps;
  if (projectUnitAssignmentId === null) return UNKNOWN_LENGTH_UNIT;
  if (projectUnitAssignmentId !== undefined) {
    const assignedIds = unitAssignments.get(projectUnitAssignmentId);
    return assignedIds ? resolveAssignedLengthUnit([assignedIds], units) : UNKNOWN_LENGTH_UNIT;
  }
  if (unitAssignments.size > 0) return resolveAssignedLengthUnit(unitAssignments.values(), units);

  let fallbackSi: string | undefined;
  for (const entry of units.values()) {
    if (!entry.isLength) continue;
    if (
      entry.kind !== "si" ||
      entry.unit === undefined ||
      (fallbackSi !== undefined && fallbackSi !== entry.unit)
    ) {
      return UNKNOWN_LENGTH_UNIT;
    }
    fallbackSi = entry.unit;
  }
  return { unit: fallbackSi, unknown: false };
}
