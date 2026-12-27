export interface TextSpanBox {
  pageIndex: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExtractedTable {
  pageIndex: number;
  headers: string[];
  rows: string[][];
}

export interface ExtractedKeyValue {
  pageIndex: number;
  key: string;
  value: string;
}

export interface StructuredDataResult {
  tables: ExtractedTable[];
  keyValues: ExtractedKeyValue[];
  /** Rows that could not be grouped into a table or key-value pair (#833). */
  ungroupedRows?: Array<{ pageIndex: number; text: string }>;
}

export interface ExtractStructuredOptions {
  rowTolerance?: number;
  colGapThreshold?: number;
}

interface GroupedRow {
  pageIndex: number;
  y: number;
  cells: Array<{ x: number; endX: number; text: string }>;
}

function mergeBucketCells(
  bucket: TextSpanBox[],
  colGapThreshold: number,
): Array<{ x: number; endX: number; text: string }> {
  bucket.sort((a, b) => a.x - b.x);
  const cells: Array<{ x: number; endX: number; text: string }> = [];
  for (const s of bucket) {
    const prev = cells.at(-1);
    if (prev && s.x - prev.endX <= colGapThreshold) {
      prev.text = `${prev.text} ${s.text.trim()}`.trim();
      prev.endX = Math.max(prev.endX, s.x + s.width);
    } else {
      cells.push({ x: s.x, endX: s.x + s.width, text: s.text.trim() });
    }
  }
  return cells;
}

function groupSpansIntoRows(
  spans: readonly TextSpanBox[],
  rowTolerance: number,
  colGapThreshold: number,
): GroupedRow[] {
  const byPage = new Map<number, TextSpanBox[]>();
  for (const s of spans) {
    if (!s.text.trim()) continue;
    const list = byPage.get(s.pageIndex) ?? [];
    list.push(s);
    byPage.set(s.pageIndex, list);
  }
  const rows: GroupedRow[] = [];
  for (const [pageIndex, pageSpans] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...pageSpans].sort((a, b) => a.y - b.y || a.x - b.x);
    const buckets: TextSpanBox[][] = [];
    for (const s of sorted) {
      const last = buckets.at(-1);
      if (last?.[0] && Math.abs(last[0].y - s.y) <= rowTolerance) last.push(s);
      else buckets.push([s]);
    }
    for (const bucket of buckets) {
      rows.push({
        pageIndex,
        y: bucket[0]?.y ?? 0,
        cells: mergeBucketCells(bucket, colGapThreshold),
      });
    }
  }
  return rows;
}

const URL_SCHEME_BEFORE_RE = /(?:^|[\s(<"'])[a-z][a-z0-9+.-]*$/i;
const MAILTO_BEFORE_RE = /(?:^|[\s(<"'])mailto$/i;
const TIME_BEFORE_RE = /(?:^|[\s([,/-]|\d{4}-\d{2}-\d{2}T)(?:[01]?\d|2[0-4])$/;
const TIME_AFTER_RE = /^[0-5]\d(?:[:\uFF1A][0-5]\d)?(?:$|[^\d])/;

function isNonKvColon(txt: string, colonIdx: number): boolean {
  const before = txt.slice(0, colonIdx);
  const after = txt.slice(colonIdx + 1);
  if (URL_SCHEME_BEFORE_RE.test(before) && after.startsWith("//")) return true;
  if (MAILTO_BEFORE_RE.test(before) && /^[^\s]+@[^\s]+/.test(after)) return true;
  return TIME_BEFORE_RE.test(before) && TIME_AFTER_RE.test(after);
}

function tryExtractSingleCellKv(pageIndex: number, txt: string): ExtractedKeyValue | null {
  const match = /[:\uFF1A]/.exec(txt);
  if (!match || match.index <= 0 || match.index >= txt.length - 1) return null;
  if (isNonKvColon(txt, match.index)) return null;
  const key = txt.slice(0, match.index).trim();
  const value = txt.slice(match.index + 1).trim();
  return key && value ? { pageIndex, key, value } : null;
}

function tryExtractKeyValue(row: GroupedRow): ExtractedKeyValue | null {
  if (row.cells.length === 1)
    return tryExtractSingleCellKv(row.pageIndex, row.cells[0]?.text ?? "");
  if (row.cells.length !== 2) return null;
  const [left, right] = [row.cells[0]?.text ?? "", row.cells[1]?.text ?? ""];
  if ((!left.endsWith(":") && !left.endsWith("\uFF1A")) || !right) return null;
  if (isNonKvColon(`${left}${right}`, left.length - 1)) return null;
  return { pageIndex: row.pageIndex, key: left.slice(0, -1).trim(), value: right.trim() };
}

function cellDistanceToHeader(
  h: { x: number; endX: number },
  c: { x: number; endX: number },
): number {
  const leftDist = Math.abs(h.x - c.x);
  const rightDist = Math.abs(h.endX - c.endX);
  const hMid = (h.x + h.endX) / 2;
  const cMid = (c.x + c.endX) / 2;
  const midDist = Math.abs(hMid - cMid);
  const overlap = Math.min(h.endX, c.endX) - Math.max(h.x, c.x);
  const gapDist = overlap >= 0 ? 0 : -overlap;
  return Math.min(leftDist, rightDist, midDist, gapDist);
}

function relaxDpCell(
  dp: number[][],
  choice: number[][],
  i: number,
  j: number,
  dist: number,
  tol: number,
): void {
  const inf = Number.POSITIVE_INFINITY;
  let best = dp[i]?.[j - 1] ?? inf;
  let picked = choice[i]?.[j - 1] ?? -1;
  const prev = dp[i - 1]?.[j - 1] ?? inf;
  if (dist <= tol && prev + dist < best) {
    best = prev + dist;
    picked = j - 1;
  }
  const rowDp = dp[i];
  const rowChoice = choice[i];
  if (rowDp) rowDp[j] = best;
  if (rowChoice) rowChoice[j] = picked;
}

function backtrackAlignedRow(
  choice: number[][],
  rowCells: readonly { text: string }[],
  m: number,
): string[] | null {
  const filled = new Array<string>(m).fill("");
  let col = m;
  for (let i = rowCells.length; i >= 1; i--) {
    const assigned = choice[i]?.[col] ?? -1;
    if (assigned < 0) return null;
    filled[assigned] = rowCells[i - 1]?.text ?? "";
    col = assigned;
  }
  return filled;
}

/**
 * Order-preserving DP column alignment supporting uniform shifts within `tol` (#998)
 * and right-aligned / center-aligned / overlapping columns (#1031).
 */
function alignRowToHeaders(
  headers: readonly { x: number; endX: number }[],
  rowCells: readonly { x: number; endX: number; text: string }[],
  tol: number,
): string[] | null {
  const k = rowCells.length;
  const m = headers.length;
  if (m < 2 || k === 0 || k > m) return null;
  const inf = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(m + 1).fill(inf));
  const choice: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(m + 1).fill(-1));
  if (dp[0]) dp[0].fill(0);

  for (let i = 1; i <= k; i++) {
    const cell = rowCells[i - 1];
    if (!cell) return null;
    for (let j = i; j <= m; j++) {
      const header = headers[j - 1];
      if (!header) continue;
      relaxDpCell(dp, choice, i, j, cellDistanceToHeader(header, cell), tol);
    }
  }
  return Number.isFinite(dp[k]?.[m] ?? inf) ? backtrackAlignedRow(choice, rowCells, m) : null;
}

function measureTableRun(
  rows: readonly GroupedRow[],
  startIdx: number,
  alignTol: number,
  headersOverride?: readonly { x: number; endX: number }[],
): { endIdx: number; dataRows: string[][] } {
  const cur = rows[startIdx];
  const anchor = headersOverride ?? cur?.cells;
  if (!anchor || anchor.length < 2) return { endIdx: startIdx + 1, dataRows: [] };
  const dataRows: string[][] = [];
  let j = headersOverride ? startIdx : startIdx + 1;
  while (j < rows.length) {
    const next = rows[j];
    if (!next || next.pageIndex !== cur?.pageIndex || next.cells.length < 2) break;
    if (tryExtractKeyValue(next)) break;
    const aligned = alignRowToHeaders(anchor, next.cells, alignTol);
    if (!aligned) break;
    dataRows.push(aligned);
    j += 1;
  }
  return { endIdx: j, dataRows };
}

function tryMeasureEmptyTopLeftTable(
  rows: readonly GroupedRow[],
  startIdx: number,
  alignTol: number,
): { endIdx: number; headers: string[]; dataRows: string[][] } | null {
  const cur = rows[startIdx];
  const next = rows[startIdx + 1];
  if (!cur || !next || cur.pageIndex !== next.pageIndex) return null;
  if (cur.cells.length < 2 || next.cells.length <= cur.cells.length) return null;
  if (tryExtractKeyValue(next)) return null;
  const alignedHeader = alignRowToHeaders(next.cells, cur.cells, alignTol);
  if (alignedHeader?.[0] !== "") return null;
  const run = measureTableRun(rows, startIdx + 1, alignTol, next.cells);
  if (run.dataRows.length < 1) return null;
  return { endIdx: run.endIdx, headers: alignedHeader, dataRows: run.dataRows };
}

/**
 * Extracts aligned multi-column tables (including sparse rows and empty top-left headers)
 * and `Key: Value` / `키：값` pairs while skipping timestamps/URLs (#833, #1433).
 */
export function extractStructuredData(
  spans: readonly TextSpanBox[],
  options: ExtractStructuredOptions = {},
): StructuredDataResult {
  const rowTolerance = options.rowTolerance ?? 6;
  const colGapThreshold = options.colGapThreshold ?? 14;
  const rows = groupSpansIntoRows(spans, rowTolerance, colGapThreshold);
  const tables: ExtractedTable[] = [];
  const keyValues: ExtractedKeyValue[] = [];
  const ungroupedRows: Array<{ pageIndex: number; text: string }> = [];
  const alignTol = Math.max(18, colGapThreshold * 1.5);

  let i = 0;
  while (i < rows.length) {
    const cur = rows[i];
    if (!cur) break;
    const kv = tryExtractKeyValue(cur);
    if (kv) {
      keyValues.push(kv);
      i += 1;
      continue;
    }
    const run = measureTableRun(rows, i, alignTol);
    if (run.dataRows.length >= 1) {
      tables.push({
        pageIndex: cur.pageIndex,
        headers: cur.cells.map((c) => c.text),
        rows: run.dataRows,
      });
      i = run.endIdx;
      continue;
    }
    const emptyCorner = tryMeasureEmptyTopLeftTable(rows, i, alignTol);
    if (emptyCorner) {
      tables.push({
        pageIndex: cur.pageIndex,
        headers: emptyCorner.headers,
        rows: emptyCorner.dataRows,
      });
      i = emptyCorner.endIdx;
      continue;
    }
    ungroupedRows.push({ pageIndex: cur.pageIndex, text: cur.cells.map((c) => c.text).join(" ") });
    i += 1;
  }
  return {
    tables,
    keyValues,
    ...(ungroupedRows.length > 0 ? { ungroupedRows } : {}),
  };
}

function escapeCsvCell(value: string): string {
  if (value.includes('"') || value.includes(",") || value.includes("\n") || value.includes("\r")) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export interface TableCsvOptions {
  /** Zero-based column indices to export, in the requested output order (#886). */
  columns?: readonly number[];
  /** Prefix formula-triggering cells (`=`, `+`, `-`, `@`, `\t`, `\r`) with `'` (default: `true`, #947). */
  neutralizeFormulas?: boolean;
}

const PLAIN_NUMBER_RE = /^[+-]?\d+(?:\.\d+)?$/;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function neutralizeCsvFormula(value: string): string {
  if (!FORMULA_PREFIX_RE.test(value)) return value;
  // Preserve plain signed numbers such as -12.5 or +42 while guarding formula expressions (#947).
  if ((value[0] === "-" || value[0] === "+") && PLAIN_NUMBER_RE.test(value.trim())) return value;
  return `'${value}`;
}

function resolveCsvColumnIndices(
  table: ExtractedTable,
  options?: TableCsvOptions,
): readonly number[] | null {
  if (!options || options.columns === undefined) return null;
  if (options.columns.length === 0) {
    throw new Error("CSV column selection cannot be empty.");
  }
  const maxCols = table.headers.length;
  for (const col of options.columns) {
    if (!Number.isInteger(col) || col < 0 || col >= maxCols) {
      throw new Error(`Invalid CSV column index: ${col} (valid range: 0..${maxCols - 1}).`);
    }
  }
  return options.columns;
}

/** Serializes an extracted table to RFC 4180 CSV text, optionally projecting columns and guarding formulas (#886, #947). */
export function tableToCsv(table: ExtractedTable, options?: TableCsvOptions): string {
  const cols = resolveCsvColumnIndices(table, options);
  const guardFormulas = options?.neutralizeFormulas ?? true;
  const formatCell = (cell: string) =>
    escapeCsvCell(guardFormulas ? neutralizeCsvFormula(cell) : cell);
  const pick = (row: readonly string[]): string => {
    const selected = cols ? cols.map((i) => row[i] ?? "") : row;
    return selected.map(formatCell).join(",");
  };
  return [pick(table.headers), ...table.rows.map(pick)].join("\n");
}

/** Serializes extracted tables and key-value pairs to formatted JSON. */
export function structuredDataToJson(result: StructuredDataResult): string {
  return JSON.stringify(result, null, 2);
}

export interface KeyValueSelection {
  /** Exact, case-sensitive key as returned by extractStructuredData. */
  key: string;
  /** Zero-based page index. Use "all" explicitly to include every page. */
  pageIndex: number | "all";
}

/**
 * Return just the matching { pageIndex, key, value } rows as a JSON array.
 * Keep source order and repeated rows. Overlapping selections never duplicate
 * a row. Empty or unmatched selections serialize as [] (#1232).
 */
export function selectedKeyValuesToJson(
  result: StructuredDataResult,
  selection: readonly KeyValueSelection[],
): string {
  const everyPage = new Set<string>();
  const byPage = new Map<number, Set<string>>();
  for (const { key, pageIndex } of selection) {
    if (pageIndex === "all") {
      everyPage.add(key);
    } else if (Number.isSafeInteger(pageIndex) && pageIndex >= 0) {
      const keys = byPage.get(pageIndex) ?? new Set<string>();
      keys.add(key);
      byPage.set(pageIndex, keys);
    }
  }
  if (!everyPage.size && !byPage.size) return "[]";

  const selected: ExtractedKeyValue[] = [];
  for (const pair of result.keyValues) {
    const { key, pageIndex } = pair;
    if (!Number.isSafeInteger(pageIndex) || pageIndex < 0) continue;
    if (!everyPage.has(key) && !byPage.get(pageIndex)?.has(key)) continue;
    // Project only the three public fields, even if a host enriched a row.
    selected.push({ pageIndex, key, value: pair.value });
  }
  return JSON.stringify(selected, null, 2);
}
