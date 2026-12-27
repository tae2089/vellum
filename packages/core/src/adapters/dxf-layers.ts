import {
  collectSnapTargets,
  type MeasurementSegment,
  type SnapTarget,
  type SnapTargetKind,
} from "../measurement-snap.js";
import { extractDxfSnapSegments } from "./dxf-advanced.js";
import type { DxfEntity } from "./dxf-parser.js";

export type DxfVisibleLayerSelection = readonly string[] | ReadonlySet<string> | null | undefined;

/**
 * Normalizes a layer visibility selection while preserving the distinction between:
 * - `null` / `undefined` => all layers visible (`null`)
 * - `[]` / empty `Set`   => all layers hidden (`new Set()`)
 */
export function normalizeVisibleLayerSet(
  visibleLayers: DxfVisibleLayerSelection,
): ReadonlySet<string> | null {
  if (visibleLayers === null || visibleLayers === undefined) return null;
  return visibleLayers instanceof Set ? visibleLayers : new Set(visibleLayers);
}

/** Filters DXF entities to only those belonging to `visibleLayers` case-insensitively (`null` shows all, empty hides all, #1665). */
export function filterDxfByLayers(
  entities: readonly DxfEntity[],
  visibleLayers: ReadonlySet<string> | null,
): DxfEntity[] {
  if (!visibleLayers) return [...entities];
  const upperVisible = new Set<string>();
  for (const name of visibleLayers) upperVisible.add(name.toUpperCase());
  return entities.filter((e) => upperVisible.has((e.layer ?? "0").toUpperCase()));
}

/**
 * Single shared visible-layer filtering helper used by BOTH DXF rendering and measurement snap generation (#1244).
 * `null`/`undefined` returns all entities; an empty array or empty Set returns `[]` (all hidden).
 */
export function resolveVisibleDxfEntities(
  entities: readonly DxfEntity[],
  visibleLayers: DxfVisibleLayerSelection,
): DxfEntity[] {
  return filterDxfByLayers(entities, normalizeVisibleLayerSet(visibleLayers));
}

/** Extracts measurement snap segments strictly from currently visible DXF layers (#1244). */
export function extractVisibleDxfSnapSegments(
  entities: readonly DxfEntity[],
  visibleLayers: DxfVisibleLayerSelection,
): MeasurementSegment[] {
  return extractDxfSnapSegments(resolveVisibleDxfEntities(entities, visibleLayers));
}

/** Collects endpoint/midpoint/intersection snap candidates strictly from visible DXF layers (#1244). */
export function collectVisibleDxfSnapTargets(
  entities: readonly DxfEntity[],
  visibleLayers: DxfVisibleLayerSelection,
  kinds?: readonly SnapTargetKind[],
): Omit<SnapTarget, "distance">[] {
  return collectSnapTargets(extractVisibleDxfSnapSegments(entities, visibleLayers), kinds);
}
