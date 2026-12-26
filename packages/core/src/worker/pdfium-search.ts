import type {
  NormalizedRect,
  PageInfo,
  SearchMatch,
  SearchOptions,
  SearchResult,
} from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import { expandDegenerateRect } from "./pdfium-search-rects.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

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

function allocUtf16LeString(pdfium: PdfiumModule, value: string): number {
  const byteLen = (value.length + 1) * 2;
  const ptr = checkedMalloc(pdfium, byteLen, "search utf16 query");
  const view = new DataView(pdfium.HEAPU8.buffer, pdfium.HEAPU8.byteOffset + ptr, byteLen);
  for (let i = 0; i < value.length; i++) {
    view.setUint16(i * 2, value.charCodeAt(i), true);
  }
  view.setUint16(value.length * 2, 0, true);
  return ptr;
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

function isWs(ch: string): boolean {
  return /\s/.test(ch);
}

function newlineLenAt(raw: string, pos: number): number {
  if (raw[pos] === "\r" && raw[pos + 1] === "\n") return 2;
  return raw[pos] === "\n" ? 1 : 0;
}

function skipLengthAt(raw: string, i: number): number {
  if (i === 0 || isWs(raw[i - 1])) return 0;
  if (raw[i] === "-") {
    const nl = newlineLenAt(raw, i + 1);
    const nextIdx = i + 1 + nl;
    return nl > 0 && nextIdx < raw.length && !isWs(raw[nextIdx]) ? 1 + nl : 0;
  }
  const nl = newlineLenAt(raw, i);
  return nl > 0 && i + nl < raw.length && !isWs(raw[i + nl]) ? nl : 0;
}

/**
 * Collapses hyphenated (`-\r?\n`) and bare (`\r?\n`) line breaks between non-whitespace
 * characters so cross-line words like `HONGGIL\r\nDONG`, `계약\r\n서`, and `inter-\nnational`
 * match and return UTF-16 ranges spanning both lines (#505).
 */
export function buildLineBreakCollapsed(raw: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let i = 0;
  while (i < raw.length) {
    const skip = skipLengthAt(raw, i);
    if (skip > 0) {
      i += skip;
      continue;
    }
    text += raw[i];
    map.push(i);
    i += 1;
  }
  return { text, map };
}

export function findCrossLineRanges(
  raw: string,
  regex: RegExp,
  requireLineBreak = true,
): Array<{ start: number; length: number }> {
  const { text, map } = buildLineBreakCollapsed(raw);
  if (requireLineBreak && text.length === raw.length) return [];
  const out: Array<{ start: number; length: number }> = [];
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  let m = re.exec(text);
  while (m !== null) {
    if (m[0].length === 0) {
      if (m.index >= text.length) break;
      re.lastIndex = m.index + 1;
    } else {
      const start = map[m.index] ?? 0;
      const end = (map[m.index + m[0].length - 1] ?? start) + 1;
      const spansBreak = /[\r\n]/.test(raw.slice(start, end));
      if (!requireLineBreak || spansBreak) {
        out.push({ start, length: end - start });
      }
    }
    m = re.exec(text);
  }
  return out;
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
    out += String.fromCharCode(pdfium._FPDFText_GetUnicode(textPage, i));
  }
  return out;
}

export function readPageTextString(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
): string {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return "";
  const textPage = pdfium._FPDFText_LoadPage(page);
  if (!textPage) {
    pdfium._FPDF_ClosePage(page);
    return "";
  }
  try {
    return readTextPageBulkString(pdfium, textPage);
  } finally {
    pdfium._FPDFText_ClosePage(textPage);
    pdfium._FPDF_ClosePage(page);
  }
}

function appendCrossLineMatches(
  pdfium: PdfiumModule,
  page: number,
  textPage: number,
  pageInfo: PageInfo,
  rectPtr: number,
  crossLineRegex: RegExp,
  seen: Set<string>,
  matches: SearchMatch[],
): void {
  const raw = readTextPageBulkString(pdfium, textPage);
  if (!raw) return;
  for (const r of findCrossLineRanges(raw, crossLineRegex, true)) {
    const key = `${r.start}:${r.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rects = collectMatchRects(pdfium, page, textPage, r.start, r.length, rectPtr, pageInfo);
    if (rects.length > 0) matches.push({ pageIndex: pageInfo.pageIndex, rects });
  }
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
  const page = pdfium._FPDF_LoadPage(docHandle, pageInfo.pageIndex);
  if (!page) return [];
  const textPage = pdfium._FPDFText_LoadPage(page);
  if (!textPage) {
    pdfium._FPDF_ClosePage(page);
    return [];
  }
  const findHandle = pdfium._FPDFText_FindStart(textPage, queryPtr, flags, 0);
  const matches: SearchMatch[] = [];
  const seen = new Set<string>();
  try {
    while (findHandle && pdfium._FPDFText_FindNext(findHandle)) {
      const startIndex = pdfium._FPDFText_GetSchResultIndex(findHandle);
      const count = pdfium._FPDFText_GetSchCount(findHandle);
      if (count <= 0) continue;
      seen.add(`${startIndex}:${count}`);
      const rects = collectMatchRects(pdfium, page, textPage, startIndex, count, rectPtr, pageInfo);
      if (rects.length > 0) matches.push({ pageIndex: pageInfo.pageIndex, rects });
    }
    appendCrossLineMatches(
      pdfium,
      page,
      textPage,
      pageInfo,
      rectPtr,
      crossLineRegex,
      seen,
      matches,
    );
  } finally {
    if (findHandle) pdfium._FPDFText_FindClose(findHandle);
    pdfium._FPDFText_ClosePage(textPage);
    pdfium._FPDF_ClosePage(page);
  }
  return matches;
}

/**
 * Collects highlight rectangles for multiple character ranges on the same page,
 * opening `_FPDF_LoadPage` and `_FPDFText_LoadPage` only once per page (#392).
 */
export function collectCharRangesRectsForPage(
  pdfium: PdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  ranges: Array<{ startIndex: number; count: number }>,
  check?: () => void,
): NormalizedRect[][] {
  if (ranges.length === 0) return [];
  const page = pdfium._FPDF_LoadPage(docHandle, pageInfo.pageIndex);
  if (!page) return ranges.map(() => []);
  const textPage = pdfium._FPDFText_LoadPage(page);
  if (!textPage) {
    pdfium._FPDF_ClosePage(page);
    return ranges.map(() => []);
  }
  const rectPtr = checkedMalloc(pdfium, 32, "search match rect");
  try {
    return ranges.map((r, index) => {
      if (index % 64 === 0) check?.();
      return collectMatchRects(pdfium, page, textPage, r.startIndex, r.count, rectPtr, pageInfo);
    });
  } finally {
    pdfium._free(rectPtr);
    pdfium._FPDFText_ClosePage(textPage);
    pdfium._FPDF_ClosePage(page);
  }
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
  const queryPtr = allocUtf16LeString(pdfium, trimmed);
  const rectPtr = checkedMalloc(pdfium, 32, "search match rect");
  const matches: SearchMatch[] = [];

  try {
    for (const pageInfo of pages) {
      matches.push(
        ...searchSinglePage(pdfium, docHandle, pageInfo, queryPtr, flags, rectPtr, crossLineRegex),
      );
    }
  } finally {
    pdfium._free(rectPtr);
    pdfium._free(queryPtr);
  }

  return { query: trimmed, matches };
}
