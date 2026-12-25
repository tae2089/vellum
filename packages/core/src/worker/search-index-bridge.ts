import { buildOfficeSearchRegex } from "../adapters/office-adapter.js";
import type { PageInfo, SearchOptions, SearchResult } from "../types.js";
import {
  collectCharRangesRectsForPage,
  findCrossLineRanges,
  readPageTextString,
} from "./pdfium-search.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { allocUtf8Checked } from "./wasm-memory.js";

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
  const ptr = allocUtf8Checked(core, text, "search index page text");
  try {
    return core._vellum_rs_index_set_page(handle, pageIndex, ptr) === 1;
  } finally {
    core._free(ptr);
  }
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
  const qPtr = allocUtf8Checked(core, payload, "search index query");
  let outPtr = 0;
  try {
    outPtr = core._vellum_rs_index_search_json(handle, qPtr);
    if (!outPtr) return [];
    const json = core.UTF8ToString(outPtr);
    return JSON.parse(json) as RustTextMatchRange[];
  } catch {
    return [];
  } finally {
    core._free(qPtr);
    if (outPtr) core._vellum_rs_free_string(outPtr);
  }
}

function searchRegexWithJs(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  query: string,
  options?: SearchOptions,
): SearchResult {
  const regex = buildOfficeSearchRegex(query, options);
  if (!regex) return { query: query.trim(), matches: [] };
  const matches: SearchResult["matches"] = [];
  for (const pageInfo of pages) {
    const raw = readPageTextString(pdfium, docHandle, pageInfo.pageIndex);
    if (!raw) continue;
    const seen = new Set<string>();
    const ranges: Array<{ startIndex: number; count: number }> = [];
    const addRange = (start: number, len: number) => {
      const key = `${start}:${len}`;
      if (len <= 0 || seen.has(key)) return;
      seen.add(key);
      ranges.push({ startIndex: start, count: len });
    };
    regex.lastIndex = 0;
    let m = regex.exec(raw);
    while (m !== null) {
      if (m[0].length === 0) regex.lastIndex = m.index + 1;
      else addRange(m.index, m[0].length);
      if (m.index >= raw.length) break;
      m = regex.exec(raw);
    }
    for (const r of findCrossLineRanges(raw, regex, true)) addRange(r.start, r.length);
    const rectGroups = collectCharRangesRectsForPage(pdfium, docHandle, pageInfo, ranges);
    for (const rects of rectGroups) {
      if (rects.length > 0) matches.push({ pageIndex: pageInfo.pageIndex, rects });
    }
  }
  return { query: query.trim(), matches };
}

export function searchWithRustIndex(
  pdfium: PdfiumModule,
  docHandle: number,
  core: VellumCoreModule,
  indexHandle: number,
  pages: PageInfo[],
  indexedPages: Set<number>,
  ensurePageText: (pageIndex: number) => void,
  query: string,
  options?: SearchOptions,
): SearchResult {
  // Always run JS regex engine for PDF regex queries so PDF and Office share identical
  // syntax ({n,m}, groups, \b, \D/\W/\S, [\d-], ^/$ multiline) and error reporting (#504, #505).
  if (options?.regex) {
    return searchRegexWithJs(pdfium, docHandle, pages, query, options);
  }
  for (const pageInfo of pages) {
    if (!indexedPages.has(pageInfo.pageIndex)) {
      ensurePageText(pageInfo.pageIndex);
    }
  }
  const hits = querySearchIndex(core, indexHandle, query, options);
  const grouped = new Map<number, Array<{ startIndex: number; count: number }>>();
  for (const hit of hits) {
    let list = grouped.get(hit.pageIndex);
    if (!list) {
      list = [];
      grouped.set(hit.pageIndex, list);
    }
    list.push({ startIndex: hit.startChar, count: hit.charLen });
  }
  const matches: SearchResult["matches"] = [];
  for (const [pageIndex, ranges] of grouped) {
    const pageInfo = pages[pageIndex];
    if (!pageInfo) continue;
    const rectGroups = collectCharRangesRectsForPage(pdfium, docHandle, pageInfo, ranges);
    for (const rects of rectGroups) {
      if (rects.length > 0) matches.push({ pageIndex, rects });
    }
  }
  return { query: query.trim(), matches };
}
