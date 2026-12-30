import { VellumError } from "./errors.js";
import {
  computeMeasurementValue,
  getMeasurementDisplayUnit,
  type MeasurementItem,
  type MeasurementKind,
  type MeasurementSummaryUnit,
} from "./measurement.js";
import { normalizeMeasurementIds } from "./measurement-identity.js";

/** Single shareable measurement entry containing only kind, computed value, and display unit (#1117). */
export interface MeasurementShareSummaryItem {
  kind: MeasurementKind;
  value: number;
  unit: MeasurementSummaryUnit;
}

/** Coordinate-, scale-metadata-, note-, ID-, and page-free measurement share summary (#1117). */
export interface MeasurementShareSummary {
  version: 1;
  items: MeasurementShareSummaryItem[];
}

function toSummaryItem(item: MeasurementItem): MeasurementShareSummaryItem {
  const value = computeMeasurementValue(item);
  if (!Number.isFinite(value)) {
    throw new VellumError(
      "ANNOTATION_FAILED",
      "Measurement value exceeds the finite numeric range.",
    );
  }
  // Construct a minimal plain object without spreading so coordinates, labels, IDs, pages, and scale never leak.
  return {
    kind: item.kind,
    value,
    unit: getMeasurementDisplayUnit(item.kind, item.scale.unit),
  };
}

/**
 * Builds a minimal measurement share summary separate from full JSON/XFDF exports (#1117).
 * Selection uses normalized document IDs. Pass the IDs of the desired items,
 * or an empty array/Set to share an empty summary.
 */
export function buildMeasurementShareSummary(
  items: readonly MeasurementItem[],
  selectedIds?: readonly string[] | ReadonlySet<string>,
): MeasurementShareSummary {
  if (selectedIds !== undefined) {
    const idSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
    if (idSet.size === 0) return { version: 1, items: [] };
    const summaryItems: MeasurementShareSummaryItem[] = [];
    for (const item of normalizeMeasurementIds(items)) {
      if (idSet.has(item.id)) summaryItems.push(toSummaryItem(item));
    }
    return { version: 1, items: summaryItems };
  }
  return { version: 1, items: items.map(toSummaryItem) };
}

/** Serializes the coordinate- and note-free measurement share summary to formatted JSON (#1117). */
export function exportMeasurementsShareSummaryJson(
  items: readonly MeasurementItem[],
  selectedIds?: readonly string[] | ReadonlySet<string>,
): string {
  return JSON.stringify(buildMeasurementShareSummary(items, selectedIds), null, 2);
}
