import { getMessages, type VellumLocale } from "./i18n.js";
import { measurementEnUi, measurementKoUi } from "./i18n-measurement.js";
import {
  computeMeasurementValue,
  getMeasurementDisplayUnit,
  type MeasurementItem,
  type MeasurementKind,
  type MeasurementScale,
  type MeasurementSummaryUnit,
  type MeasurementUnit,
} from "./measurement.js";
import { normalizeMeasurementIds } from "./measurement-identity.js";

/**
 * Exact physical length conversion factors to millimeters.
 * `"px"` is non-physical and cannot convert to physical length units.
 */
export const MEASUREMENT_UNIT_TO_MM: Readonly<Partial<Record<MeasurementUnit, number>>> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

/**
 * Default relative tolerance for reference scale comparison (`0.01%`).
 * - Linear items (`distance`, `perimeter`) compare `pixelsPerMm` (or `pixelsPerPx`).
 * - Area items (`area`) compare squared scale factors (`pixelsPerMm²` or `pixelsPerPx²`),
 *   so rounding errors in linear scale are evaluated at their squared impact on area.
 */
export const DEFAULT_SCALE_RELATIVE_TOLERANCE = 1e-4;

export type ScaleComparisonStatus = "match" | "mismatch" | "unset";

export type ScaleMismatchReason =
  "none" | "reference-unset" | "record-scale-invalid" | "incompatible-unit" | "scale-differs";

export interface ScaleComparisonOptions {
  /** Locale for guidance messages (defaults to `"en"`). */
  locale?: VellumLocale;
  /** Relative difference threshold for `match` (defaults to `DEFAULT_SCALE_RELATIVE_TOLERANCE`). */
  relativeTolerance?: number;
}

export interface MeasurementScaleComparison {
  itemId: string;
  kind: MeasurementKind;
  status: ScaleComparisonStatus;
  reason: ScaleMismatchReason;
  /** Snapshot of the record's stored scale (original record is never mutated). */
  recordScale: MeasurementScale;
  /** Snapshot of the active reference scale, or `null` when unset/invalid. */
  referenceScale: MeasurementScale | null;
  /** Original computed value using the record's own stored scale (never recalculated). */
  originalValue: number;
  /** Display unit suffix derived from the record's own stored scale and kind. */
  originalUnit: MeasurementSummaryUnit;
  /** True when stored and reference unit symbols differ (even if physically equivalent). */
  unitDiffers: boolean;
  /** Relative difference in linear (distance/perimeter) or squared (area) scale, or `null`. */
  relativeDifference: number | null;
  /** Localized ko/en guidance text for reviewers. */
  message: string;
}

export interface MeasurementScaleComparisonReport {
  referenceScale: MeasurementScale | null;
  items: MeasurementScaleComparison[];
  matchCount: number;
  mismatchCount: number;
  unsetCount: number;
}

function isValidScaleValue(scale: MeasurementScale | null | undefined): scale is MeasurementScale {
  return (
    scale !== null &&
    scale !== undefined &&
    typeof scale.pixelsPerUnit === "number" &&
    Number.isFinite(scale.pixelsPerUnit) &&
    scale.pixelsPerUnit > 0
  );
}

/** Converts a physical measurement scale to `pixelsPerMm`, or `null` for `"px"` / invalid scales. */
export function scaleToPixelsPerMm(scale: MeasurementScale): number | null {
  if (!isValidScaleValue(scale)) return null;
  const mmPerUnit = MEASUREMENT_UNIT_TO_MM[scale.unit];
  if (mmPerUnit === undefined) return null;
  return scale.pixelsPerUnit / mmPerUnit;
}

function trimDecimalZeros(value: string): string {
  const [mantissa = "", exponent] = value.split("e");
  const trimmed = mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa;
  return exponent === undefined ? trimmed : `${trimmed}e${exponent}`;
}

/**
 * Formats a `pixelsPerUnit` scale ratio to a readable precision with trailing decimal zeros stripped (#1666).
 * Preserves significant digits for very small positive scales so values like `0.004` do not render as `0`.
 */
export function formatScaleValue(pixelsPerUnit: number, maxDecimals = 2): string {
  if (!Number.isFinite(pixelsPerUnit) || pixelsPerUnit <= 0) return "1";
  const safeDecimals = Math.max(0, Math.min(6, Math.trunc(maxDecimals)));
  const fixed = trimDecimalZeros(pixelsPerUnit.toFixed(safeDecimals));
  return Number(fixed) !== 0 ? fixed : trimDecimalZeros(pixelsPerUnit.toPrecision(3));
}

function resolveComparisonFactor(
  recordScale: MeasurementScale,
  referenceScale: MeasurementScale,
): { record: number; reference: number } | null {
  if (recordScale.unit === "px" || referenceScale.unit === "px") {
    if (recordScale.unit !== referenceScale.unit) return null;
    return { record: recordScale.pixelsPerUnit, reference: referenceScale.pixelsPerUnit };
  }
  const recordPpm = scaleToPixelsPerMm(recordScale);
  const refPpm = scaleToPixelsPerMm(referenceScale);
  if (recordPpm === null || refPpm === null) return null;
  if (recordPpm > 0 && refPpm > 0) return { record: recordPpm, reference: refPpm };

  // Compare proportional factors when conversion to pixels/mm underflows.
  const recordMm = MEASUREMENT_UNIT_TO_MM[recordScale.unit];
  const refMm = MEASUREMENT_UNIT_TO_MM[referenceScale.unit];
  if (recordMm === undefined || refMm === undefined) return null;
  const max = Math.max(recordScale.pixelsPerUnit, referenceScale.pixelsPerUnit);
  return {
    record: recordScale.pixelsPerUnit / max / recordMm,
    reference: referenceScale.pixelsPerUnit / max / refMm,
  };
}

function computeRelativeDifference(
  kind: MeasurementKind,
  recordFactor: number,
  referenceFactor: number,
): number {
  const larger = Math.max(recordFactor, referenceFactor);
  const smaller = Math.min(recordFactor, referenceFactor);
  if (!(larger > 0)) return 0;
  const linearDifference = (larger - smaller) / larger;
  return kind === "area" ? linearDifference * (1 + smaller / larger) : linearDifference;
}

/**
 * Compares a single measurement record's stored unit & scale against `referenceScale` (#1245).
 * Never modifies the record or recalculates its stored value.
 */
export function compareMeasurementToReferenceScale(
  item: MeasurementItem,
  referenceScale: MeasurementScale | null | undefined,
  options: ScaleComparisonOptions = {},
): MeasurementScaleComparison {
  const locale = options.locale ?? "en";
  const ui = getMessages(locale).ui;
  const fallbackUi = locale === "ko" ? measurementKoUi : measurementEnUi;
  const tol =
    options.relativeTolerance !== undefined &&
    Number.isFinite(options.relativeTolerance) &&
    options.relativeTolerance >= 0
      ? options.relativeTolerance
      : DEFAULT_SCALE_RELATIVE_TOLERANCE;
  const originalValue = computeMeasurementValue(item);
  const originalUnit = getMeasurementDisplayUnit(item.kind, item.scale.unit);
  const recordScale = { ...item.scale };

  if (!isValidScaleValue(referenceScale)) {
    return {
      itemId: item.id,
      kind: item.kind,
      status: "unset",
      reason: "reference-unset",
      recordScale,
      referenceScale: null,
      originalValue,
      originalUnit,
      unitDiffers: false,
      relativeDifference: null,
      message: ui.measurementScaleUnsetNotice ?? fallbackUi.measurementScaleUnsetNotice,
    };
  }

  const refSnapshot = { ...referenceScale };
  const unitDiffers = item.scale.unit !== referenceScale.unit;

  if (!isValidScaleValue(item.scale)) {
    return {
      itemId: item.id,
      kind: item.kind,
      status: "mismatch",
      reason: "record-scale-invalid",
      recordScale,
      referenceScale: refSnapshot,
      originalValue,
      originalUnit,
      unitDiffers,
      relativeDifference: null,
      message: ui.measurementScaleInvalidNotice ?? fallbackUi.measurementScaleInvalidNotice,
    };
  }

  const factors = resolveComparisonFactor(item.scale, referenceScale);
  if (!factors) {
    return {
      itemId: item.id,
      kind: item.kind,
      status: "mismatch",
      reason: "incompatible-unit",
      recordScale,
      referenceScale: refSnapshot,
      originalValue,
      originalUnit,
      unitDiffers,
      relativeDifference: null,
      message:
        ui.measurementScaleIncompatibleUnitNotice ??
        fallbackUi.measurementScaleIncompatibleUnitNotice,
    };
  }

  const relativeDifference = computeRelativeDifference(
    item.kind,
    factors.record,
    factors.reference,
  );
  const isMatch = relativeDifference <= tol;
  return {
    itemId: item.id,
    kind: item.kind,
    status: isMatch ? "match" : "mismatch",
    reason: isMatch ? "none" : "scale-differs",
    recordScale,
    referenceScale: refSnapshot,
    originalValue,
    originalUnit,
    unitDiffers,
    relativeDifference,
    message: isMatch
      ? (ui.measurementScaleMatch ?? fallbackUi.measurementScaleMatch)
      : (ui.measurementScaleMismatchNotice ?? fallbackUi.measurementScaleMismatchNotice),
  };
}

/** Compares the document's measurements against the reference scale, using normalized item IDs. */
export function compareMeasurementsToReferenceScale(
  items: readonly MeasurementItem[],
  referenceScale: MeasurementScale | null | undefined,
  options: ScaleComparisonOptions = {},
): MeasurementScaleComparisonReport {
  const refSnapshot = isValidScaleValue(referenceScale) ? { ...referenceScale } : null;
  const comparisons = normalizeMeasurementIds(items).map((item) =>
    compareMeasurementToReferenceScale(item, refSnapshot, options),
  );
  let matchCount = 0;
  let mismatchCount = 0;
  let unsetCount = 0;
  for (const c of comparisons) {
    if (c.status === "match") matchCount += 1;
    else if (c.status === "mismatch") mismatchCount += 1;
    else unsetCount += 1;
  }
  return {
    referenceScale: refSnapshot,
    items: comparisons,
    matchCount,
    mismatchCount,
    unsetCount,
  };
}
