import type { MeasurementItem } from "./measurement.js";

/**
 * Gives every record in one document (including all its pages) a distinct ID.
 * The first occurrence of a supplied ID keeps it. Later occurrences receive
 * the next available `~N` suffix starting at 2, reserving all supplied IDs first.
 * Records keep their order and data, and valid unique inputs keep their identity.
 */
export function normalizeMeasurementIds(items: MeasurementItem[]): MeasurementItem[];
export function normalizeMeasurementIds(
  items: readonly MeasurementItem[],
): readonly MeasurementItem[];
export function normalizeMeasurementIds(
  items: readonly MeasurementItem[],
): readonly MeasurementItem[] {
  const reserved = new Set(items.map(({ id }) => id));
  if (reserved.size === items.length) return items;

  const seen = new Set<string>();
  const nextSuffix = new Map<string, number>();
  return items.map((item) => {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      return item;
    }

    let suffix = nextSuffix.get(item.id) ?? 2;
    let id = `${item.id}~${suffix}`;
    while (reserved.has(id)) {
      suffix++;
      id = `${item.id}~${suffix}`;
    }
    reserved.add(id);
    nextSuffix.set(item.id, suffix + 1);
    return { ...item, id };
  });
}
