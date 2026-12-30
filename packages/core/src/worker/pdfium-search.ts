import type {
  NormalizedRect,
  PageInfo,
  SearchMatch,
  SearchOptions,
  SearchResult,
} from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import { findCrossLineRanges } from "./pdfium-search-collapse.js";
import { expandDegenerateRect } from "./pdfium-search-rects.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc, withWasmBuffers } from "./wasm-memory.js";

export { buildLineBreakCollapsed, findCrossLineRanges } from "./pdfium-search-collapse.js";

const FPDF_MATCHCASE = 0x00000001;
const UTF16LE_DECODER = new TextDecoder("utf-16le");

export function normalizePdfRect(
  left: number,
  top: number,
  right: number,
  bottom: number,
  pageWidth: number,
  pageHeight: number,
): NormalizedRect {
  const safeW = pageWidth > 0 ? pageWidth : 1;
  const safeH = pageHeight > 0 ? pageHeight : 1;
  const minX = Math.min(left, right);
  const maxX = Math.max(left, right);
  const minY = Math.min(bottom, top);
  const maxY = Math.max(bottom, top);
  return {
    left: minX / safeW,
    top: (safeH - maxY) / safeH,
    width: Math.max(0, maxX - minX) / safeW,
    height: Math.max(0, maxY - minY) / safeH,
  };
}

export function mergeAdjacentLineRects(rects: NormalizedRect[]): NormalizedRect[] {
  if (rects.length <= 1) {
    return rects;
  }
  const merged: NormalizedRect[] = [{ ...rects[0] }];
  for (let i = 1; i < rects.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = rects[i];
    const prevBottom = prev.top + prev.height;
    const currBottom = curr.top + curr.height;
    const verticalOverlap = Math.min(prevBottom, currBottom) - Math.max(prev.top, curr.top);
    const minH = Math.min(prev.height, curr.height);
    const maxH = Math.max(prev.height, curr.height);
    const prevRight = prev.left + prev.width;
    const horizontalGap = curr.left - prevRight;

    const sameLine = minH > 0 && verticalOverlap >= minH * 0.5;
    const adjacent = horizontalGap <= maxH * 0.6 && horizontalGap >= -maxH * 0.5;
    if (sameLine && adjacent) {
      const left = Math.min(prev.left, curr.left);
      const top = Math.min(prev.top, curr.top);
      const right = Math.max(prevRight, curr.left + curr.width);
      const bottom = Math.max(prevBottom, currBottom);
      merged[merged.length - 1] = { left, top, width: right - left, height: bottom - top };
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

function collectMatchRects(
  pdfium: PdfiumModule,
  page: number,
  textPage: number,
  startIndex: number,
  count: number,
  rectPtr: number,
  pageInfo: PageInfo,
): NormalizedRect[] {
  const rectCount = pdfium._FPDFText_CountRects(textPage, startIndex, count);
  const rects: NormalizedRect[] = [];
  for (let i = 0; i < rectCount; i++) {
    const ok = pdfium._FPDFText_GetRect(
      textPage,
      i,
      rectPtr,
      rectPtr + 8,
      rectPtr + 16,
      rectPtr + 24,
    );
    if (!ok) {
      continue;
    }
    const base = rectPtr >> 3;
    const rawL = pdfium.HEAPF64[base] ?? 0;
    const rawT = pdfium.HEAPF64[base + 1] ?? 0;
    const rawR = pdfium.HEAPF64[base + 2] ?? 0;
    const rawB = pdfium.HEAPF64[base + 3] ?? 0;
    const fixed = expandDegenerateRect(
      pdfium,
      textPage,
      startIndex,
      count,
      rawL,
      rawT,
      rawR,
      rawB,
      rectPtr,
    );
    rects.push(
      pdfRectToNormalized(pdfium, page, fixed.left, fixed.top, fixed.right, fixed.bottom, pageInfo),
    );
  }
  return mergeAdjacentLineRects(rects);
}

/**
 * Reads an entire page's UTF-16 text in a single WASM call via `_FPDFText_GetText`,
 * falling back to `_FPDFText_GetUnicode` when the binding is unavailable.
 */
export function readTextPageBulkString(pdfium: PdfiumModule, textPage: number): string {
  const count = pdfium._FPDFText_CountChars(textPage);
  if (count <= 0) return "";
  if (typeof pdfium._FPDFText_GetText === "function") {
    const bufLen = (count + 1) * 2;
    const ptr = checkedMalloc(pdfium, bufLen, "search bulk text");
    try {
      const written = pdfium._FPDFText_GetText(textPage, 0, count, ptr);
      if (written > 1) {
        const charCount = Math.min(count, written - 1);
        return UTF16LE_DECODER.decode(pdfium.HEAPU8.subarray(ptr, ptr + charCount * 2));
      }
      return "";
    } finally {
      pdfium._free(ptr);
    }
  }
  let out = "";
  for (let i = 0; i < count; i++) {
    const code = pdfium._FPDFText_GetUnicode(textPage, i);
    out += code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
  }
  return out;
}

function withTextPage<T>(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  run: (page: number, textPage: number) => T,
): T | undefined {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return;
  try {
    const textPage = pdfium._FPDFText_LoadPage(page);
    if (!textPage) return;
    try {
      return run(page, textPage);
    } finally {
      pdfium._FPDFText_ClosePage(textPage);
    }
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
}

export function readPageTextString(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
): string {
  return (
    withTextPage(pdfium, docHandle, pageIndex, (_, textPage) =>
      readTextPageBulkString(pdfium, textPage),
    ) ?? ""
  );
}

export interface PageTextRange {
  startIndex: number;
  count: number;
}

/** Merge hits from separate passes in source order before calculating any rectangles. */
export function orderPageRanges(ranges: PageTextRange[]): PageTextRange[] {
  ranges.sort((a, b) => a.startIndex - b.startIndex || a.count - b.count);
  return ranges.filter(
    ({ startIndex, count }, index) =>
      index === 0 ||
      startIndex !== ranges[index - 1].startIndex ||
      count !== ranges[index - 1].count,
  );
}

function searchSinglePage(
  pdfium: PdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  queryPtr: number,
  flags: number,
  rectPtr: number,
  crossLineRegex: RegExp,
): SearchMatch[] {
  return (
    withTextPage(pdfium, docHandle, pageInfo.pageIndex, (page, textPage) => {
      const matches: SearchMatch[] = [];
      const ranges: PageTextRange[] = [];
      const findHandle = pdfium._FPDFText_FindStart(textPage, queryPtr, flags, 0);
      try {
        while (findHandle && pdfium._FPDFText_FindNext(findHandle)) {
          const startIndex = pdfium._FPDFText_GetSchResultIndex(findHandle);
          const count = pdfium._FPDFText_GetSchCount(findHandle);
          if (count > 0) ranges.push({ startIndex, count });
        }
      } finally {
        if (findHandle) pdfium._FPDFText_FindClose(findHandle);
      }
      const raw = readTextPageBulkString(pdfium, textPage);
      for (const { start, length } of findCrossLineRanges(raw, crossLineRegex)) {
        ranges.push({ startIndex: start, count: length });
      }
      for (const { startIndex, count } of orderPageRanges(ranges)) {
        const rects = collectMatchRects(
          pdfium,
          page,
          textPage,
          startIndex,
          count,
          rectPtr,
          pageInfo,
        );
        if (rects.length > 0) matches.push({ pageIndex: pageInfo.pageIndex, rects });
      }
      return matches;
    }) ?? []
  );
}

/**
 * Collects highlight rectangles for multiple character ranges on the same page,
 * opening `_FPDF_LoadPage` and `_FPDFText_LoadPage` only once per page (#392).
 */
export function collectCharRangesRectsForPage(
  pdfium: PdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  ranges: PageTextRange[],
  check?: () => void,
  supplement?: (rawText: string) => PageTextRange[],
): NormalizedRect[][] {
  if (ranges.length === 0 && !supplement) return [];
  return (
    withTextPage(pdfium, docHandle, pageInfo.pageIndex, (page, textPage) => {
      const merged = supplement
        ? orderPageRanges([...ranges, ...supplement(readTextPageBulkString(pdfium, textPage))])
        : ranges;
      if (merged.length === 0) return [];
      return withWasmBuffers(pdfium, ({ malloc }) => {
        const rectPtr = malloc(32, "search match rect");
        return merged.map((r, index) => {
          if (index % 64 === 0) check?.();
          return collectMatchRects(
            pdfium,
            page,
            textPage,
            r.startIndex,
            r.count,
            rectPtr,
            pageInfo,
          );
        });
      });
    }) ?? ranges.map(() => [])
  );
}

export function collectCharRangeRects(
  pdfium: PdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  startIndex: number,
  count: number,
): NormalizedRect[] {
  return (
    collectCharRangesRectsForPage(pdfium, docHandle, pageInfo, [{ startIndex, count }])[0] ?? []
  );
}

export function searchDocument(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  query: string,
  options?: SearchOptions,
): SearchResult {
  const trimmed = query.trim();
  if (!trimmed) {
    return { query, matches: [] };
  }

  const flags = options?.caseSensitive ? FPDF_MATCHCASE : 0;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const crossLineRegex = new RegExp(escaped, options?.caseSensitive ? "g" : "gi");
  return withWasmBuffers(pdfium, ({ utf16, malloc }) => {
    const queryPtr = utf16(trimmed, "search utf16 query");
    const rectPtr = malloc(32, "search match rect");
    const matches: SearchMatch[] = [];
    for (const pageInfo of pages) {
      matches.push(
        ...searchSinglePage(pdfium, docHandle, pageInfo, queryPtr, flags, rectPtr, crossLineRegex),
      );
    }
    return { query: trimmed, matches };
  });
}
