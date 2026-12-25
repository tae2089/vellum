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

function tryExtractKeyValue(row: GroupedRow): ExtractedKeyValue | null {
  if (row.cells.length === 1) {
    const txt = row.cells[0]?.text ?? "";
    const match = /[:\uFF1A]/.exec(txt);
    if (match && match.index > 0 && match.index < txt.length - 1) {
      const key = txt.slice(0, match.index).trim();
      const value = txt.slice(match.index + 1).trim();
      if (key && value) return { pageIndex: row.pageIndex, key, value };
    }
  }
  if (row.cells.length === 2) {
    const left = row.cells[0]?.text ?? "";
    const right = row.cells[1]?.text ?? "";
    if ((left.endsWith(":") || left.endsWith("\uFF1A")) && right) {
      return { pageIndex: row.pageIndex, key: left.slice(0, -1).trim(), value: right.trim() };
    }
  }
  return null;
}

function alignRowToHeaders(
  headers: readonly { x: number }[],
  rowCells: readonly { x: number; text: string }[],
  tol: number,
): string[] | null {
  if (headers.length < 2 || rowCells.length === 0 || rowCells.length > headers.length) return null;
  const filled = new Array<string>(headers.length).fill("");
  let minCol = 0;
  for (const cell of rowCells) {
    let bestCol = -1;
    let bestDist = tol + 1;
    for (let c = minCol; c < headers.length; c++) {
      const dist = Math.abs(cell.x - (headers[c]?.x ?? 0));
      if (dist <= tol && dist < bestDist) {
        bestDist = dist;
        bestCol = c;
      }
    }
    if (bestCol < 0) return null;
    filled[bestCol] = cell.text;
    minCol = bestCol + 1;
  }
  return filled;
}

function measureTableRun(
  rows: readonly GroupedRow[],
  startIdx: number,
  alignTol: number,
): { endIdx: number; dataRows: string[][] } {
  const cur = rows[startIdx];
  if (!cur || cur.cells.length < 2) return { endIdx: startIdx + 1, dataRows: [] };
  const dataRows: string[][] = [];
  let j = startIdx + 1;
  while (j < rows.length) {
    const next = rows[j];
    if (!next || next.pageIndex !== cur.pageIndex || next.cells.length < 2) break;
    if (tryExtractKeyValue(next)) break;
    const aligned = alignRowToHeaders(cur.cells, next.cells, alignTol);
    if (!aligned) break;
    dataRows.push(aligned);
    j += 1;
  }
  return { endIdx: j, dataRows };
}

/**
 * Extracts aligned multi-column tables (including sparse rows with blank cells) and
 * `Key: Value` / `키：값` pairs from positioned text spans (#833).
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
