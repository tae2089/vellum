import { applyAutoFitColumnWidths } from "./xlsx-autofit.js";
import { consumeXlsxLayoutWork, mergeColHiddenRanges, type XlsxLayoutBudget } from "./xlsx-caps.js";
import { computeMaxAnchorRow, filterAnchorsForSheetBounds } from "./xlsx-drawings.js";
import type {
  XlsxCell,
  XlsxColHiddenRange,
  XlsxColWidthRange,
  XlsxMergeRange,
  XlsxSheet,
} from "./xlsx-types.js";

const ROW_HEADER_W = 42;
const COL_HEADER_H = 26;
const DEFAULT_COL_W = 104;
export const MAX_XLSX_CANVAS_DIM = 16384;

export interface XlsxColumnLayout {
  width: number;
  rowHeaderW: number;
  colHeaderH: number;
  rowHeaderX: number;
  colXs: number[];
  colWidths: number[];
  truncatedCols: boolean;
  rawHiddenRangeCount: number;
  mergedHiddenRangeCount: number;
  hiddenRangeProbes: number;
  workUnits: number;
}

interface WidthEvent {
  col: number;
  kind: 0 | 1; // 0 = end (exclusive), 1 = start
  priority: number;
  width: number;
}

function pickBestActiveWidth(active: ReadonlyMap<number, number>): {
  priority: number;
  width: number;
} {
  let priority = Number.POSITIVE_INFINITY;
  let width = 0;
  for (const [prio, w] of active) {
    if (prio < priority) {
      priority = prio;
      width = w;
    }
  }
  return { priority, width };
}

function appendWidthSegment(
  out: XlsxColWidthRange[],
  startCol: number,
  endCol: number,
  width: number,
): void {
  const last = out[out.length - 1];
  if (last && last.maxCol + 1 === startCol && last.width === width) {
    last.maxCol = endCol;
  } else {
    out.push({ minCol: startCol, maxCol: endCol, width });
  }
}

function buildSortedWidthEvents(ranges: readonly XlsxColWidthRange[]): WidthEvent[] {
  const events: WidthEvent[] = [];
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (!r || r.maxCol < r.minCol) continue;
    events.push({ col: r.minCol, kind: 1, priority: i, width: r.width });
    events.push({ col: r.maxCol + 1, kind: 0, priority: i, width: r.width });
  }
  events.sort((a, b) => a.col - b.col || a.kind - b.kind || a.priority - b.priority);
  return events;
}

/**
 * Converts possibly overlapping `<col min max width>` ranges into sorted disjoint
 * intervals preserving original first-match-wins semantics for linear sweeping (#1688).
 */
export function normalizeColWidthRangesForSweep(
  ranges: readonly XlsxColWidthRange[],
): XlsxColWidthRange[] {
  if (ranges.length <= 1) {
    return ranges.filter((r) => r.maxCol >= r.minCol).map((r) => ({ ...r }));
  }
  const events = buildSortedWidthEvents(ranges);
  const active = new Map<number, number>();
  const out: XlsxColWidthRange[] = [];
  let prevCol = 0;
  let best = { priority: Number.POSITIVE_INFINITY, width: 0 };
  let i = 0;
  while (i < events.length) {
    const col = events[i]?.col ?? 0;
    if (best.priority !== Number.POSITIVE_INFINITY && col > prevCol) {
      appendWidthSegment(out, prevCol, col - 1, best.width);
    }
    while (i < events.length && events[i]?.col === col) {
      const ev = events[i++];
      if (!ev) continue;
      if (ev.kind === 1) active.set(ev.priority, ev.width);
      else active.delete(ev.priority);
    }
    best = pickBestActiveWidth(active);
    prevCol = col;
  }
  return out;
}

interface SweepCursor {
  hiddenCursor: number;
  widthCursor: number;
  probes: number;
}

function isColHiddenAtCursor(
  sheet: XlsxSheet,
  mergedHidden: readonly XlsxColHiddenRange[],
  col: number,
  cursor: SweepCursor,
): boolean {
  if (sheet.hiddenCols?.has(col)) return true;
  if (mergedHidden.length === 0) return false;
  while (cursor.hiddenCursor < mergedHidden.length) {
    cursor.probes += 1;
    const r = mergedHidden[cursor.hiddenCursor];
    if (!r || r.maxCol >= col) break;
    cursor.hiddenCursor += 1;
  }
  const cur = mergedHidden[cursor.hiddenCursor];
  if (!cur) return false;
  cursor.probes += 1;
  return col >= cur.minCol && col <= cur.maxCol;
}

function resolveColWidthAtCursor(
  sheet: XlsxSheet,
  widthRanges: readonly XlsxColWidthRange[],
  col: number,
  defaultColW: number,
  cursor: SweepCursor,
): number {
  const exact = sheet.colWidths.get(col);
  if (exact !== undefined) return exact;
  while (cursor.widthCursor < widthRanges.length) {
    const wr = widthRanges[cursor.widthCursor];
    if (!wr || wr.maxCol >= col) break;
    cursor.widthCursor += 1;
  }
  const cur = widthRanges[cursor.widthCursor];
  return cur && col >= cur.minCol && col <= cur.maxCol ? cur.width : defaultColW;
}

/** Columns are never squeezed below this width to fit the canvas limit. */
const FITTED_COL_W = 320;

function widestColumn(sheet: XlsxSheet, defaultColW: number): number {
  let widest = defaultColW;
  for (const w of sheet.colWidths.values()) widest = Math.max(widest, w);
  for (const r of sheet.colWidthRanges ?? []) widest = Math.max(widest, r.width);
  return widest;
}

function sweepColumns(
  sheet: XlsxSheet,
  mergedHidden: readonly XlsxColHiddenRange[],
  widthRanges: readonly XlsxColWidthRange[],
  defaultColW: number,
  availableW: number,
  maxColW: number,
) {
  const colWidths: number[] = [];
  const colOffsets: number[] = [];
  const cursor: SweepCursor = { hiddenCursor: 0, widthCursor: 0, probes: 0 };
  const colCount = Math.max(1, sheet.cols);
  let contentW = 0;
  let evaluated = 0;
  let truncated = false;
  for (let c = 0; c < colCount; c++) {
    evaluated += 1;
    const hidden = isColHiddenAtCursor(sheet, mergedHidden, c, cursor);
    const w = hidden
      ? 0
      : Math.min(maxColW, resolveColWidthAtCursor(sheet, widthRanges, c, defaultColW, cursor));
    if (c > 0 && contentW + w > availableW) {
      truncated = true;
      break;
    }
    colOffsets.push(contentW);
    colWidths.push(w);
    contentW += w;
  }
  return { colWidths, colOffsets, contentW, evaluated, truncated, probes: cursor.probes };
}

/**
 * Computes column positions/widths once per sheet using sorted, merged hidden-column
 * ranges and a linear monotonic cursor instead of rescanning ranges per column (#1688).
 */
export function computeXlsxColumnLayout(
  rawSheet: XlsxSheet,
  defaultColW = rawSheet.defaultColWidth ?? DEFAULT_COL_W,
  budget?: XlsxLayoutBudget,
  autoFitColumns = false,
): XlsxColumnLayout {
  const sheet = autoFitColumns ? applyAutoFitColumnWidths(rawSheet, defaultColW) : rawSheet;
  const showHeaders = sheet.showRowColHeaders !== false;
  const rowHeaderW = showHeaders ? ROW_HEADER_W : 0;
  const colHeaderH = showHeaders ? COL_HEADER_H : 0;
  const rawHidden = sheet.hiddenColRanges ?? [];
  const mergedHidden = mergeColHiddenRanges(rawHidden);
  const widthRanges = normalizeColWidthRangesForSweep(sheet.colWidthRanges ?? []);
  const prepWork = rawHidden.length + (sheet.colWidthRanges?.length ?? 0);
  if (budget) {
    budget.columnLayoutComputes += 1;
    consumeXlsxLayoutWork(budget, prepWork, sheet.name);
  }

  const availableW = MAX_XLSX_CANVAS_DIM - rowHeaderW - 16;
  let maxColW = widestColumn(sheet, defaultColW);
  let probes = 0;
  let columnsEvaluated = 0;
  const sweep = () => {
    const result = sweepColumns(sheet, mergedHidden, widthRanges, defaultColW, availableW, maxColW);
    probes += result.probes;
    columnsEvaluated += result.evaluated;
    return result;
  };
  let swept = sweep();
  // Narrow the widest columns before giving up on the ones that do not fit (#2682).
  while (swept.truncated && maxColW > FITTED_COL_W) {
    maxColW = Math.max(FITTED_COL_W, Math.floor(maxColW * 0.8));
    swept = sweep();
  }
  const { colWidths, colOffsets, contentW } = swept;

  const workUnits = prepWork + columnsEvaluated + probes;
  if (budget) {
    budget.hiddenRangeProbes += probes;
    consumeXlsxLayoutWork(budget, columnsEvaluated + probes, sheet.name);
  }

  const width = Math.max(842, rowHeaderW + contentW + 16);
  const rowHeaderX = sheet.rightToLeft ? width - rowHeaderW : 0;
  const colXs = colOffsets.map((off, idx) =>
    sheet.rightToLeft ? rowHeaderX - (off + (colWidths[idx] ?? 0)) : rowHeaderW + off,
  );
  return {
    width,
    rowHeaderW,
    colHeaderH,
    rowHeaderX,
    colXs,
    colWidths,
    truncatedCols: swept.truncated,
    rawHiddenRangeCount: rawHidden.length,
    mergedHiddenRangeCount: mergedHidden.length,
    hiddenRangeProbes: probes,
    workUnits,
  };
}

function findPageIndexForRow(pageRanges: ReadonlyArray<[number, number]>, row: number): number {
  let lo = 0;
  let hi = pageRanges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = pageRanges[mid];
    if (!range) return -1;
    if (row < range[0]) hi = mid - 1;
    else if (row >= range[1]) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Buckets sheet cells into sorted page ranges in a single pass (#1688). */
export function bucketCellsByPageRanges(
  cells: Iterable<XlsxCell>,
  pageRanges: ReadonlyArray<[number, number]>,
): XlsxCell[][] {
  const buckets: XlsxCell[][] = pageRanges.map(() => []);
  for (const cell of cells) {
    const idx = findPageIndexForRow(pageRanges, cell.row);
    if (idx >= 0) buckets[idx]?.push(cell);
  }
  for (const list of buckets) list.sort((a, b) => a.row - b.row || a.col - b.col);
  return buckets;
}

function findFirstOverlappingPage(
  pageRanges: ReadonlyArray<[number, number]>,
  startRow: number,
): number {
  let lo = 0;
  let hi = pageRanges.length - 1;
  let result = pageRanges.length;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = pageRanges[mid];
    if (!range) break;
    if (range[1] > startRow) {
      result = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return result;
}

/** Buckets merges into overlapping page ranges in a single pass (#1688). */
export function bucketMergesByPageRanges(
  merges: readonly XlsxMergeRange[],
  pageRanges: ReadonlyArray<[number, number]>,
  sheetName: string,
  budget?: XlsxLayoutBudget,
): XlsxMergeRange[][] {
  const buckets: XlsxMergeRange[][] = pageRanges.map(() => []);
  if (merges.length === 0 || pageRanges.length === 0) return buckets;
  let work = 0;
  for (const merge of merges) {
    let idx = findFirstOverlappingPage(pageRanges, merge.startRow);
    while (idx < pageRanges.length) {
      const range = pageRanges[idx];
      if (!range || range[0] > merge.endRow) break;
      buckets[idx]?.push(merge);
      work += 1;
      idx += 1;
      if (budget && work >= 10_000) {
        consumeXlsxLayoutWork(budget, work, sheetName);
        work = 0;
      }
    }
  }
  if (budget && work > 0) consumeXlsxLayoutWork(budget, work, sheetName);
  return buckets;
}

export function attachDrawnObjectsToSheet(
  sheet: XlsxSheet,
  drawn: {
    charts: NonNullable<XlsxSheet["charts"]>;
    images: NonNullable<XlsxSheet["images"]>;
    shapes: NonNullable<XlsxSheet["shapes"]>;
    warnings: string[];
  },
  warnings: string[],
  expandBounds: (s: XlsxSheet, items: ReadonlyArray<{ toRow: number; toCol: number }>) => void,
): void {
  const maxAllowedRow = computeMaxAnchorRow(sheet);
  const charts = filterAnchorsForSheetBounds(
    sheet.name,
    drawn.charts,
    "chart",
    maxAllowedRow,
    warnings,
  );
  const images = filterAnchorsForSheetBounds(
    sheet.name,
    drawn.images,
    "image",
    maxAllowedRow,
    warnings,
  );
  const shapes = filterAnchorsForSheetBounds(
    sheet.name,
    drawn.shapes,
    "shape",
    maxAllowedRow,
    warnings,
  );
  if (charts.length > 0) {
    sheet.charts = charts;
    if (!sheet.chartSheet) expandBounds(sheet, charts);
  }
  if (images.length > 0) {
    sheet.images = images;
    expandBounds(sheet, images);
  }
  if (shapes.length > 0) {
    sheet.shapes = shapes;
    expandBounds(sheet, shapes);
  }
  warnings.push(...drawn.warnings);
}

export { attachXlsxBandAndViewFlags, parseSheetViewFlags } from "./xlsx-sheet-meta.js";
