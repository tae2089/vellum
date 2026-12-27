import {
  XLSX_MAX_MERGE_SPAN_CELLS,
  XLSX_MAX_MERGES_PER_SHEET,
  XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET,
} from "../office-limits.js";
import type { XlsxMergeRange } from "./xlsx-types.js";

export interface FilteredSheetMerges {
  merges: XlsxMergeRange[];
  totalMergedCells: number;
  omittedMergeCount: number;
  overlappingMergeCount: number;
}

function findFirstActiveEndAtOrAfter(active: readonly XlsxMergeRange[], col: number): number {
  let lo = 0;
  let hi = active.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = active[mid];
    if (item && item.endCol < col) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function computeEffectiveMergeSpan(merge: XlsxMergeRange, maxSingleSpan: number): number {
  const rows = merge.endRow - merge.startRow + 1;
  const cols = merge.endCol - merge.startCol + 1;
  if (rows <= 0 || cols <= 0) return 0;
  return Math.min(rows * cols, maxSingleSpan);
}

function dedupAndSortMerges(
  candidates: readonly XlsxMergeRange[],
  limit: number,
): { unique: XlsxMergeRange[]; exactDuplicates: number } {
  const seenExact = new Set<string>();
  const tagged: Array<{ merge: XlsxMergeRange; origIdx: number }> = [];
  let exactDuplicates = 0;
  for (let i = 0; i < limit; i++) {
    const m = candidates[i];
    if (!m) continue;
    const key = `${m.startRow}:${m.startCol}:${m.endRow}:${m.endCol}`;
    if (seenExact.has(key)) {
      exactDuplicates += 1;
      continue;
    }
    seenExact.add(key);
    tagged.push({ merge: m, origIdx: i });
  }
  tagged.sort(
    (a, b) =>
      a.merge.startRow - b.merge.startRow ||
      a.merge.startCol - b.merge.startCol ||
      a.origIdx - b.origIdx,
  );
  return { unique: tagged.map((t) => t.merge), exactDuplicates };
}

function pruneInactiveMerges(active: XlsxMergeRange[], startRow: number): void {
  let write = 0;
  for (let r = 0; r < active.length; r++) {
    const a = active[r];
    if (a && a.endRow >= startRow) {
      active[write] = a;
      write += 1;
    }
  }
  active.length = write;
}

/**
 * Deduplicates exact/overlapping merge ranges and enforces per-sheet merge count and
 * total effective merged-cell caps (#1392). Mirrors Rust `filter_and_cap_merges` exactly.
 *
 * Invariant: accepted merges are pairwise 2D-disjoint and processed in ascending
 * `(startRow, startCol)` order, so all merges in `active` containing `cur.startRow`
 * have strictly disjoint, sorted `[startCol, endCol]` intervals.
 */
export function filterAndCapSheetMerges(
  candidates: readonly XlsxMergeRange[],
  maxMerges = XLSX_MAX_MERGES_PER_SHEET,
  maxMergedCells = XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET,
  maxSingleSpan = XLSX_MAX_MERGE_SPAN_CELLS,
): FilteredSheetMerges {
  const limitedCount = Math.min(candidates.length, maxMerges);
  let omittedMergeCount = candidates.length - limitedCount;
  const { unique, exactDuplicates } = dedupAndSortMerges(candidates, limitedCount);
  let overlappingMergeCount = exactDuplicates;

  const merges: XlsxMergeRange[] = [];
  const active: XlsxMergeRange[] = [];
  let totalMergedCells = 0;

  for (const cur of unique) {
    if (active.length > 0) pruneInactiveMerges(active, cur.startRow);
    const idx = findFirstActiveEndAtOrAfter(active, cur.startCol);
    const hit = active[idx];
    if (hit && hit.startCol <= cur.endCol) {
      overlappingMergeCount += 1;
      continue;
    }
    const effectiveSpan = computeEffectiveMergeSpan(cur, maxSingleSpan);
    if (merges.length >= maxMerges || totalMergedCells + effectiveSpan > maxMergedCells) {
      omittedMergeCount += 1;
      continue;
    }
    totalMergedCells += effectiveSpan;
    merges.push(cur);
    active.splice(idx, 0, cur);
  }

  return { merges, totalMergedCells, omittedMergeCount, overlappingMergeCount };
}

/** Formats document warnings when merges are deduplicated or omitted due to caps (#1392). */
export function collectMergeCapWarnings(
  sheetName: string,
  omittedMergeCount: number,
  overlappingMergeCount: number,
): string[] {
  const warnings: string[] = [];
  if (overlappingMergeCount > 0) {
    warnings.push(
      `Sheet "${sheetName}" skipped ${overlappingMergeCount} duplicate or overlapping merge range(s).`,
    );
  }
  if (omittedMergeCount > 0) {
    warnings.push(
      `Sheet "${sheetName}" truncated: omitted ${omittedMergeCount} merge range(s) beyond sheet merge cap.`,
    );
  }
  return warnings;
}

/** Parses worksheet `<mergeCell>` blocks, deduplicates overlaps, and enforces caps (#1392). */
export function parseSheetMergesWithCaps(
  xml: string,
  name: string,
  matchBlocks: (xml: string, tag: string) => ReadonlyArray<{ header: string; body: string }>,
  getAttr: (header: string, attr: string) => string | null,
  parseRange: (ref: string) => XlsxMergeRange | null,
): {
  merges: XlsxMergeRange[];
  maxRow: number;
  maxCol: number;
  omittedMergeCount: number;
  overlappingMergeCount: number;
  warnings: string[];
} {
  const candidates: XlsxMergeRange[] = [];
  for (const mc of matchBlocks(xml, "mergeCell")) {
    const ref = getAttr(mc.header, "ref");
    const parsed = ref ? parseRange(ref) : null;
    if (parsed) candidates.push(parsed);
  }
  const filtered = filterAndCapSheetMerges(candidates, XLSX_MAX_MERGES_PER_SHEET);
  let maxRow = 0;
  let maxCol = 0;
  for (const m of filtered.merges) {
    maxRow = Math.max(maxRow, m.endRow);
    maxCol = Math.max(maxCol, m.endCol);
  }
  return {
    merges: filtered.merges,
    maxRow,
    maxCol,
    omittedMergeCount: filtered.omittedMergeCount,
    overlappingMergeCount: filtered.overlappingMergeCount,
    warnings: collectMergeCapWarnings(
      name,
      filtered.omittedMergeCount,
      filtered.overlappingMergeCount,
    ),
  };
}
