import type { ExtractStructuredOptions, TextSpanBox } from "./pdf-data-extract.js";

export interface CellBounds {
  x: number;
  endX: number;
  height: number;
}

interface GroupedCell extends CellBounds {
  text: string;
}

export interface GroupedRow {
  pageIndex: number;
  top: number;
  bottom: number;
  cells: GroupedCell[];
}

function blankGap(previous: GroupedRow | undefined, next: GroupedRow | undefined): number {
  if (!previous || !next || previous.pageIndex !== next.pageIndex) return 0;
  return Math.max(0, next.top - previous.bottom);
}

export function startsSeparateTable(
  rows: readonly GroupedRow[],
  index: number,
  maxRowGap: number | undefined,
): boolean {
  const previous = rows[index - 1];
  const next = rows[index];
  if (!previous || !next || previous.pageIndex !== next.pageIndex) return false;
  const gap = blankGap(previous, next);
  if (maxRowGap !== undefined) return gap > maxRowGap;

  const height = Math.max(previous.bottom - previous.top, next.bottom - next.top);
  if (!(height > 0)) return false;
  const nearbyGap = Math.max(
    height,
    blankGap(rows[index - 2], previous),
    blankGap(next, rows[index + 1]),
  );
  // Permit a missing row at the neighboring pitch (row height plus blank gap).
  return gap > nearbyGap + (height + nearbyGap);
}

function boxHeight(span: TextSpanBox): number {
  return Number.isFinite(span.height) && span.height > 0 ? span.height : 0;
}

function sameRow(anchor: TextSpanBox, span: TextSpanBox, tolerance?: number): boolean {
  if (tolerance != null) return Math.abs(anchor.y - span.y) <= tolerance;
  if (anchor.y === span.y) return true;
  const anchorHeight = boxHeight(anchor);
  const spanHeight = boxHeight(span);
  const smaller = Math.min(anchorHeight, spanHeight);
  // Text sizes can differ on one baseline. Compare their shared vertical extent.
  const overlap =
    Math.min(anchor.y + anchorHeight, span.y + spanHeight) - Math.max(anchor.y, span.y);
  return smaller > 0 && overlap >= smaller / 2;
}

function mergeBucketCells(bucket: TextSpanBox[], gapThreshold?: number): GroupedCell[] {
  bucket.sort((a, b) => a.x - b.x);
  const cells: GroupedCell[] = [];
  for (const span of bucket) {
    const prev = cells.at(-1);
    const height = boxHeight(span);
    const endX = span.x + span.width;
    // The smaller text box sets the local scale for a gap between word fragments.
    if (prev && span.x - prev.endX <= (gapThreshold ?? Math.min(prev.height, height))) {
      prev.text = `${prev.text} ${span.text.trim()}`.trim();
      prev.endX = Math.max(prev.endX, endX);
      prev.height = Math.max(prev.height, height);
    } else {
      cells.push({ x: span.x, endX, height, text: span.text.trim() });
    }
  }
  return cells;
}

export function groupSpansIntoRows(
  spans: readonly TextSpanBox[],
  { rowTolerance, colGapThreshold }: ExtractStructuredOptions,
): GroupedRow[] {
  const byPage = new Map<number, TextSpanBox[]>();
  for (const span of spans) {
    if (!span.text.trim()) continue;
    const list = byPage.get(span.pageIndex) ?? [];
    list.push(span);
    byPage.set(span.pageIndex, list);
  }

  const rows: GroupedRow[] = [];
  for (const [pageIndex, pageSpans] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    pageSpans.sort((a, b) => a.y - b.y || a.x - b.x);
    const buckets: TextSpanBox[][] = [];
    for (const span of pageSpans) {
      const last = buckets.at(-1);
      if (last?.[0] && sameRow(last[0], span, rowTolerance)) last.push(span);
      else buckets.push([span]);
    }
    for (const bucket of buckets) {
      const top = bucket[0]?.y ?? 0;
      const bottom = bucket.reduce((end, span) => Math.max(end, span.y + boxHeight(span)), top);
      rows.push({ pageIndex, top, bottom, cells: mergeBucketCells(bucket, colGapThreshold) });
    }
  }
  return rows;
}
