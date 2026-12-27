import { buildOfficeSearchRegex } from "../adapters/office-search.js";
import { VellumError } from "../errors.js";
import { type RegexSession, withRegexSession } from "../regex-session.js";
import type { PageInfo, SearchOptions, SearchResult } from "../types.js";
import {
  buildLineBreakCollapsed,
  collectCharRangesRectsForPage,
  findCrossLineRanges,
  orderPageRanges,
  type PageTextRange,
  readPageTextString,
} from "./pdfium-search.js";
import { hasLineBreakOrSoftHyphen, needsCrossLineSupplement } from "./pdfium-search-collapse.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

export interface RustTextMatchRange {
  pageIndex: number;
  startChar: number;
  charLen: number;
  snippet: string;
}

export function createSearchIndex(core: VellumCoreModule): number {
  return typeof core._vellum_rs_index_create === "function" ? core._vellum_rs_index_create() : 0;
}

export function destroySearchIndex(core: VellumCoreModule, handle: number): void {
  if (handle && typeof core._vellum_rs_index_destroy === "function") {
    core._vellum_rs_index_destroy(handle);
  }
}

export function clearSearchIndex(core: VellumCoreModule, handle: number): void {
  if (handle && typeof core._vellum_rs_index_clear === "function") {
    core._vellum_rs_index_clear(handle);
  }
}

export function setSearchIndexPage(
  core: VellumCoreModule,
  handle: number,
  pageIndex: number,
  text: string,
): boolean {
  if (!handle || typeof core._vellum_rs_index_set_page !== "function") return false;
  return withWasmBuffers(core, ({ utf8 }) => {
    const ptr = utf8(text, "search index page text");
    return core._vellum_rs_index_set_page(handle, pageIndex, ptr) === 1;
  });
}

export function querySearchIndex(
  core: VellumCoreModule,
  handle: number,
  query: string,
  options?: SearchOptions,
): RustTextMatchRange[] {
  if (!handle || typeof core._vellum_rs_index_search_json !== "function") return [];
  const payload = JSON.stringify({
    query,
    caseSensitive: Boolean(options?.caseSensitive),
    wholeWord: Boolean(options?.wholeWord),
    regex: Boolean(options?.regex),
  });
  return withWasmBuffers(core, ({ utf8 }) => {
    const qPtr = utf8(payload, "search index query");
    let outPtr = 0;
    try {
      outPtr = core._vellum_rs_index_search_json(handle, qPtr);
      if (!outPtr) return [];
      const json = core.UTF8ToString(outPtr);
      return JSON.parse(json) as RustTextMatchRange[];
    } catch {
      return [];
    } finally {
      if (outPtr) core._vellum_rs_free_string(outPtr);
    }
  });
}

async function regexPageRanges(session: RegexSession, raw: string) {
  const ranges = (await session.match(raw)).map(({ start, length }) => ({
    startIndex: start,
    count: length,
  }));
  if (hasLineBreakOrSoftHyphen(raw)) {
    const { text, map } = buildLineBreakCollapsed(raw);
    if (text.length !== raw.length) {
      for (const { start, length } of await session.match(text)) {
        const startIndex = map[start];
        const count = map[start + length - 1] + 1 - startIndex;
        // Only a range spanning a removed line break can be a new hit.
        if (count > length) ranges.push({ startIndex, count });
      }
    }
  }
  return orderPageRanges(ranges);
}

async function searchRegexWithJs(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  query: string,
  options: SearchOptions,
  current: () => boolean,
): Promise<SearchResult> {
  const regex = buildOfficeSearchRegex(query, options);
  if (!regex || !pages.length) return { query: query.trim(), matches: [] };
  return withRegexSession(regex, async (session) => {
    const matches: SearchResult["matches"] = [];
    // No PDFium text/page handles may survive a yield to the matching worker.
    const check = () => {
      session.check();
      if (!current()) throw new VellumError("SEARCH_FAILED", "Document changed during search.");
    };
    for (const pageInfo of pages) {
      check();
      const raw = readPageTextString(pdfium, docHandle, pageInfo.pageIndex);
      if (!raw) continue;
      const ranges = await regexPageRanges(session, raw);
      check();
      const groups = collectCharRangesRectsForPage(pdfium, docHandle, pageInfo, ranges, check);
      for (const rects of groups) {
        if (rects.length > 0) matches.push({ pageIndex: pageInfo.pageIndex, rects });
      }
    }
    return { query: query.trim(), matches };
  });
}

function buildCrossLineRegex(trimmed: string, caseSensitive?: boolean): RegExp | null {
  if (!trimmed) return null;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, caseSensitive ? "g" : "gi");
}

function buildCrossLineSupplementFn(
  trimmed: string,
  crossLineRegex: RegExp | null,
  wholeWord: boolean,
): ((raw: string) => PageTextRange[]) | undefined {
  if (!crossLineRegex) return undefined;
  return (raw: string) => {
    if (!raw || !needsCrossLineSupplement(raw, trimmed)) return [];
    return findCrossLineRanges(raw, crossLineRegex, true, wholeWord).map((hit) => ({
      startIndex: hit.start,
      count: hit.length,
    }));
  };
}

export async function searchWithRustIndex(
  pdfium: PdfiumModule,
  docHandle: number,
  core: VellumCoreModule,
  indexHandle: number,
  pages: PageInfo[],
  indexedPages: Set<number>,
  ensurePageText: (pageIndex: number) => void,
  query: string,
  options?: SearchOptions,
  current: () => boolean = () => true,
): Promise<SearchResult> {
  // Always run JS regex engine for PDF regex queries so PDF and Office share identical
  // syntax ({n,m}, groups, \b, \D/\W/\S, [\d-], ^/$ multiline) and error reporting (#504, #505).
  if (options?.regex) {
    return searchRegexWithJs(pdfium, docHandle, pages, query, options, current);
  }
  for (const pageInfo of pages) {
    if (!indexedPages.has(pageInfo.pageIndex)) {
      ensurePageText(pageInfo.pageIndex);
    }
  }
  const hits = querySearchIndex(core, indexHandle, query, options);
  const grouped = new Map<number, PageTextRange[]>();
  for (const hit of hits) {
    let list = grouped.get(hit.pageIndex);
    if (!list) {
      list = [];
      grouped.set(hit.pageIndex, list);
    }
    list.push({ startIndex: hit.startChar, count: hit.charLen });
  }
  const trimmed = query.trim();
  const supplement = buildCrossLineSupplementFn(
    trimmed,
    buildCrossLineRegex(trimmed, options?.caseSensitive),
    Boolean(options?.wholeWord),
  );
  const matches: SearchResult["matches"] = [];
  // The host can supply a previously built WASM module that emits cross-line hits last
  // or omits `\u0002`/`\u00AD`/cross-line phrase matches (#505, #1427).
  // Pass `supplement` into `collectCharRangesRectsForPage` to keep one page load per page (#392).
  for (const pageInfo of pages) {
    const { pageIndex } = pageInfo;
    const ranges = grouped.get(pageIndex) ?? [];
    const rectGroups = collectCharRangesRectsForPage(
      pdfium,
      docHandle,
      pageInfo,
      ranges,
      undefined,
      supplement,
    );
    for (const rects of rectGroups) {
      if (rects.length > 0) matches.push({ pageIndex, rects });
    }
  }
  return { query: trimmed, matches };
}
