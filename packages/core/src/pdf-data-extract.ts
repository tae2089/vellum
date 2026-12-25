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

function tryExtractKeyValue(row: GroupedRow): ExtractedKeyValue | null {
  if (row.cells.length === 1) {
    const txt = row.cells[0]?.text ?? "";
    const colonIdx = txt.indexOf(":");
    if (colonIdx > 0 && colonIdx < txt.length - 1) {
      const key = txt.slice(0, colonIdx).trim();
      const value = txt.slice(colonIdx + 1).trim();
      if (key && value) return { pageIndex: row.pageIndex, key, value };
    }
  }
  if (row.cells.length === 2) {
    const left = row.cells[0]?.text ?? "";
    const right = row.cells[1]?.text ?? "";
    if (left.endsWith(":") && right) {
      return { pageIndex: row.pageIndex, key: left.slice(0, -1).trim(), value: right.trim() };
    }
  }
  return null;
}

function columnsAligned(
  a: readonly { x: number }[],
  b: readonly { x: number }[],
  tol: number,
): boolean {
  if (a.length < 2 || a.length !== b.length) return false;
  return a.every((cell, i) => Math.abs(cell.x - (b[i]?.x ?? 0)) <= tol);
}

function measureTableRunEnd(
  rows: readonly GroupedRow[],
  startIdx: number,
  alignTol: number,
): number {
  const cur = rows[startIdx];
  if (!cur || cur.cells.length < 2) return startIdx + 1;
  let j = startIdx + 1;
  while (j < rows.length) {
    const next = rows[j];
    if (
      !next ||
      next.pageIndex !== cur.pageIndex ||
      !columnsAligned(cur.cells, next.cells, alignTol)
    ) {
      break;
    }
    j += 1;
  }
  return j;
}

/**
 * Extracts aligned multi-column tables and `Key: Value` pairs from positioned text spans.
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
    const endIdx = measureTableRunEnd(rows, i, alignTol);
    if (endIdx - i >= 2) {
      tables.push({
        pageIndex: cur.pageIndex,
        headers: cur.cells.map((c) => c.text),
        rows: rows.slice(i + 1, endIdx).map((r) => r.cells.map((c) => c.text)),
      });
      i = endIdx;
      continue;
    }
    i += 1;
  }
  return { tables, keyValues };
}

function escapeCsvCell(value: string): string {
  if (value.includes('"') || value.includes(",") || value.includes("\n") || value.includes("\r")) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

/** Serializes an extracted table to RFC 4180 CSV text. */
export function tableToCsv(table: ExtractedTable): string {
  const lines = [
    table.headers.map(escapeCsvCell).join(","),
    ...table.rows.map((row) => row.map(escapeCsvCell).join(",")),
  ];
  return lines.join("\n");
}

/** Serializes extracted tables and key-value pairs to formatted JSON. */
export function structuredDataToJson(result: StructuredDataResult): string {
  return JSON.stringify(result, null, 2);
}
