import { assertOfficeXmlDepth } from "../office-limits.js";
import { type BalancedTagMatch, matchBalancedTags } from "../office-xml-balance.js";

export interface BalancedTagRange {
  start: number;
  end: number;
  openEnd: number;
  closeStart: number;
  attrs: string;
  selfClosing: boolean;
}

function isTagNameBoundary(ch: string | undefined): boolean {
  return !ch || ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ">" || ch === "/";
}

function findTagOpenClose(xml: string, from: number): { end: number; selfClosing: boolean } | null {
  let quote: string | null = null;
  for (let i = from; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") {
      return { end: i + 1, selfClosing: xml[i - 1] === "/" };
    }
  }
  return null;
}

function findMatchingCloseEnd(xml: string, tagName: string, startFrom: number): number | null {
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let depth = 1;
  let scan = startFrom;
  while (scan < xml.length && depth > 0) {
    const nextOpen = xml.indexOf(openToken, scan);
    const nextClose = xml.indexOf(closeToken, scan);
    if (nextClose === -1) return null;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      if (!isTagNameBoundary(xml[nextOpen + openToken.length])) {
        scan = nextOpen + openToken.length;
        continue;
      }
      const nestedHeader = findTagOpenClose(xml, nextOpen + openToken.length);
      if (!nestedHeader) return null;
      if (!nestedHeader.selfClosing) {
        depth += 1;
        assertOfficeXmlDepth(depth);
      }
      scan = nestedHeader.end;
      continue;
    }
    depth -= 1;
    if (depth === 0) return nextClose;
    scan = nextClose + closeToken.length;
  }
  return null;
}

/** Finds the first balanced `<tagName ...>...</tagName>` (or self-closing) block starting at `from`. */
export function findBalancedTagRange(
  xml: string,
  tagName: string,
  from = 0,
): BalancedTagRange | null {
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let cursor = from;
  while (cursor < xml.length) {
    const openIdx = xml.indexOf(openToken, cursor);
    if (openIdx === -1) return null;
    if (!isTagNameBoundary(xml[openIdx + openToken.length])) {
      cursor = openIdx + openToken.length;
      continue;
    }
    const headerEnd = findTagOpenClose(xml, openIdx + openToken.length);
    if (!headerEnd) return null;
    const rawAttrs = xml.slice(
      openIdx + openToken.length,
      headerEnd.selfClosing ? headerEnd.end - 2 : headerEnd.end - 1,
    );
    if (headerEnd.selfClosing) {
      return {
        start: openIdx,
        end: headerEnd.end,
        openEnd: headerEnd.end,
        closeStart: headerEnd.end,
        attrs: rawAttrs,
        selfClosing: true,
      };
    }
    const closeStart = findMatchingCloseEnd(xml, tagName, headerEnd.end);
    if (closeStart === null) return null;
    return {
      start: openIdx,
      end: closeStart + closeToken.length,
      openEnd: headerEnd.end,
      closeStart,
      attrs: rawAttrs,
      selfClosing: false,
    };
  }
  return null;
}

function toBalancedTagRange(m: BalancedTagMatch): BalancedTagRange {
  return {
    start: m.start,
    end: m.end,
    openEnd: m.openEnd,
    closeStart: m.closeStart,
    attrs: m.attrs,
    selfClosing: m.selfClosing,
  };
}

/** Finds all top-level (non-nested) balanced `<tagName>` ranges in a single O(n) pass. (#482, #1289) */
export function findTopLevelTagRanges(xml: string, tagName: string): BalancedTagRange[] {
  return matchBalancedTags(xml, [tagName]).map(toBalancedTagRange);
}

/** Finds all balanced `<tagName>` ranges at every nesting depth in `xml` (#939, #1289). */
export function findAllTagRanges(xml: string, tagName: string): BalancedTagRange[] {
  const ranges: BalancedTagRange[] = [];
  const walk = (base: number, slice: string, depth: number) => {
    assertOfficeXmlDepth(depth);
    for (const m of matchBalancedTags(slice, [tagName])) {
      const next = toBalancedTagRange(m);
      ranges.push({
        start: base + next.start,
        end: base + next.end,
        openEnd: base + next.openEnd,
        closeStart: base + next.closeStart,
        attrs: next.attrs,
        selfClosing: next.selfClosing,
      });
      if (!next.selfClosing) {
        walk(base + next.openEnd, slice.slice(next.openEnd, next.closeStart), depth + 1);
      }
    }
  };
  walk(0, xml, 1);
  return ranges;
}

/** Collects balanced `<w:pict>` and `<w:drawing>` blocks inside a paragraph so edits never orphan closing tags. */
export function extractEmbeddedVisualBlocks(inner: string): string[] {
  const blocks: Array<{ start: number; xml: string }> = [];
  for (const tag of ["w:pict", "w:drawing"]) {
    for (const r of findTopLevelTagRanges(inner, tag)) {
      blocks.push({ start: r.start, xml: inner.slice(r.start, r.end) });
    }
  }
  blocks.sort((a, b) => a.start - b.start);
  return blocks.map((b) => b.xml);
}

function findInnermostCellIndex(p: BalancedTagRange, cells: readonly BalancedTagRange[]): number {
  let bestCellIdx = -1;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (let cIdx = 0; cIdx < cells.length; cIdx++) {
    const cell = cells[cIdx];
    if (!cell || p.start < cell.openEnd || p.end > cell.closeStart) continue;
    const span = cell.end - cell.start;
    if (span < bestSpan) {
      bestSpan = span;
      bestCellIdx = cIdx;
    }
  }
  return bestCellIdx;
}

/** Checks whether deleting paragraph `index` would leave its innermost enclosing `<w:tc>` empty (#939). */
export function computeTableCellKeepSet(
  xml: string,
  paragraphs: readonly BalancedTagRange[],
  deleteIndices: ReadonlySet<number>,
): Set<number> {
  const keepIndices = new Set<number>();
  const cells = findAllTagRanges(xml, "w:tc");
  const membersByCell = new Map<number, number[]>();

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const p = paragraphs[pIdx];
    if (!p) continue;
    const cellIdx = findInnermostCellIndex(p, cells);
    if (cellIdx < 0) continue;
    const list = membersByCell.get(cellIdx);
    if (list) list.push(pIdx);
    else membersByCell.set(cellIdx, [pIdx]);
  }

  for (const memberIndices of membersByCell.values()) {
    if (memberIndices.some((idx) => !deleteIndices.has(idx))) continue;
    const last = memberIndices.at(-1);
    if (last !== undefined) keepIndices.add(last);
  }
  return keepIndices;
}
