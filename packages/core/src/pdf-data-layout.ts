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
  cells: GroupedCell[];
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
      rows.push({ pageIndex, cells: mergeBucketCells(bucket, colGapThreshold) });
    }
  }
  return rows;
}
