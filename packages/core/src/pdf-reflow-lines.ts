import type { NormalizedRect, PageTextContent, TextSpan } from "./types.js";

interface ReflowLine {
  text: string;
  fontSize: number;
}

function codePointOffsets(text: string): number[] | undefined {
  if (!/[\u{10000}-\u{10FFFF}]/u.test(text)) return;
  const offsets = [0];
  let offset = 0;
  for (const character of text) {
    offset += character.length;
    offsets.push(offset);
  }
  return offsets;
}

function offsetRange(span: TextSpan, source: string, offsets?: readonly number[]) {
  const start = offsets ? offsets[span.charStart] : span.charStart;
  const end = offsets ? offsets[span.charEnd] : span.charEnd;
  if (start === undefined || end === undefined || start < 0 || end < start) return;
  if (source.slice(start, end) === span.text) return { start, end };
}

function inlineGap(
  previous: TextSpan,
  next: TextSpan,
  source: string,
  offsets?: readonly number[],
): string | undefined {
  const left = offsetRange(previous, source, offsets);
  const right = offsetRange(next, source, offsets);
  if (!left || !right || right.start < left.end) return;
  const separator = source.slice(left.end, right.start);
  if (/^[\p{Zs}\t]*$/u.test(separator)) return separator;
}

function sameCell(a: TextSpan, b: TextSpan): boolean {
  return (
    a.cell?.sheetIndex === b.cell?.sheetIndex &&
    a.cell?.row === b.cell?.row &&
    a.cell?.column === b.cell?.column &&
    a.tableCell?.tableIndex === b.tableCell?.tableIndex &&
    a.tableCell?.row === b.tableCell?.row &&
    a.tableCell?.column === b.tableCell?.column
  );
}

function hasLineOverlap(a: NormalizedRect, b: NormalizedRect): boolean {
  const sharedHeight = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return sharedHeight > 0 && sharedHeight >= Math.min(a.height, b.height) / 2;
}

function areNeighbors(a: NormalizedRect, b: NormalizedRect, page: PageTextContent): boolean {
  const gap = Math.max(a.left, b.left) - Math.min(a.left + a.width, b.left + b.width);
  // One local line height of separation allows ordinary word gaps without joining columns.
  return gap * page.pageWidth <= Math.max(a.height, b.height) * page.pageHeight;
}

/** Joins adjacent PDF spans only when source text, coordinates and cell identity agree. */
export function collectPdfReflowLines(page: PageTextContent): ReflowLine[] {
  const lines: ReflowLine[] = [];
  const offsets = codePointOffsets(page.fullText);
  let first: TextSpan | undefined;
  let previous: TextSpan | undefined;
  let fontSize = 12;
  let parts: string[] = [];

  for (const span of page.spans) {
    const gap =
      first &&
      previous &&
      sameCell(previous, span) &&
      hasLineOverlap(first.rect, span.rect) &&
      areNeighbors(previous.rect, span.rect, page)
        ? (inlineGap(previous, span, page.fullText) ??
          (offsets && inlineGap(previous, span, page.fullText, offsets)))
        : undefined;

    if (gap === undefined) {
      if (parts.length > 0) lines.push({ text: parts.join(""), fontSize });
      first = span;
      fontSize = span.fontSize ?? 12;
      parts = [span.text];
    } else {
      fontSize = Math.max(fontSize, span.fontSize ?? 12);
      parts.push(gap, span.text);
    }
    previous = span;
  }
  if (parts.length > 0) lines.push({ text: parts.join(""), fontSize });
  return lines;
}
