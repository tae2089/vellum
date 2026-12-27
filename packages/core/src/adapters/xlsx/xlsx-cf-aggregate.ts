import { getNumericCellValue } from "./xlsx-cf-formula.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

/** Cell visits one sheet may spend on ranges in conditional formatting formulas. */
const MAX_RANGE_VISITS = 5_000_000;
/** Minimum charge per distinct range, which also bounds how many results are cached. */
const RANGE_BASE_COST = 32;

export interface CfRect {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

/** What the supported functions need to know about the numbers in their arguments. */
export interface CfStats {
  count: number;
  sum: number;
  min: number;
  max: number;
}

const FUNCTIONS = new Map<string, (s: CfStats) => number | null>([
  ["AVERAGE", (s) => (s.count > 0 ? s.sum / s.count : null)],
  ["COUNT", (s) => s.count],
  ["MAX", (s) => (s.count > 0 ? s.max : 0)],
  ["MIN", (s) => (s.count > 0 ? s.min : 0)],
  ["SUM", (s) => s.sum],
]);

export function isCfFunction(name: string): boolean {
  return FUNCTIONS.has(name);
}

export function applyCfFunction(name: string, stats: CfStats): number | null {
  return FUNCTIONS.get(name)?.(stats) ?? null;
}

export function emptyCfStats(): CfStats {
  return {
    count: 0,
    sum: 0,
    min: Number.POSITIVE_INFINITY,
    max: Number.NEGATIVE_INFINITY,
  };
}

export function mergeCfStats(into: CfStats, from: CfStats): void {
  into.count += from.count;
  into.sum += from.sum;
  into.min = Math.min(into.min, from.min);
  into.max = Math.max(into.max, from.max);
}

export function singleCfStats(value: number): CfStats {
  return { count: 1, sum: value, min: value, max: value };
}

interface RangeCache {
  visitsLeft: number;
  results: Map<string, CfStats | null>;
}
const caches = new WeakMap<XlsxSheet, RangeCache>();

function* cellsInRect(sheet: XlsxSheet, rect: CfRect): Generator<XlsxCell | undefined> {
  const area = (rect.r1 - rect.r0 + 1) * (rect.c1 - rect.c0 + 1);
  if (area <= sheet.cells.size) {
    for (let r = rect.r0; r <= rect.r1; r++) {
      for (let c = rect.c0; c <= rect.c1; c++) {
        yield sheet.cells.get(`${r}:${c}`) ?? sheet.hiddenCells?.get(`${r}:${c}`);
      }
    }
    return;
  }
  for (const cells of [sheet.cells, sheet.hiddenCells]) {
    for (const cell of cells?.values() ?? []) {
      const inRows = cell.row >= rect.r0 && cell.row <= rect.r1;
      if (inRows && cell.col >= rect.c0 && cell.col <= rect.c1) yield cell;
    }
  }
}

function scanRange(sheet: XlsxSheet, rect: CfRect): CfStats | null {
  const stats = emptyCfStats();
  for (const cell of cellsInRect(sheet, rect)) {
    if (cell?.rawType === "e") return null;
    const value = getNumericCellValue(cell);
    if (value !== null) mergeCfStats(stats, singleCfStats(value));
  }
  return stats;
}

/**
 * Summarises the numbers in a range. Results are cached per sheet, and `null` is returned for a
 * range that holds an error or once the sheet has used up its visit budget.
 */
export function cfRangeStats(sheet: XlsxSheet, rect: CfRect): CfStats | null {
  const cache = caches.get(sheet) ?? { visitsLeft: MAX_RANGE_VISITS, results: new Map() };
  caches.set(sheet, cache);
  const key = `${rect.r0}:${rect.c0}:${rect.r1}:${rect.c1}`;
  const known = cache.results.get(key);
  if (known !== undefined) return known;
  const area = (rect.r1 - rect.r0 + 1) * (rect.c1 - rect.c0 + 1);
  const stored = sheet.cells.size + (sheet.hiddenCells?.size ?? 0);
  const cost = Math.max(RANGE_BASE_COST, Math.min(area, stored));
  if (cost > cache.visitsLeft) return null;
  cache.visitsLeft -= cost;
  const stats = scanRange(sheet, rect);
  cache.results.set(key, stats);
  return stats;
}
