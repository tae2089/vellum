import type { PageInfo, SearchOptions, SearchResult } from "../types.js";
import { collectCharRangeRects } from "./pdfium-search.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";

const textEncoder = new TextEncoder();

export interface RustTextMatchRange {
  pageIndex: number;
  startChar: number;
  charLen: number;
  snippet: string;
}

function allocUtf8(core: VellumCoreModule, value: string): number {
  const bytes = textEncoder.encode(value);
  const ptr = core._malloc(bytes.byteLength + 1);
  core.HEAPU8.set(bytes, ptr);
  core.HEAPU8[ptr + bytes.byteLength] = 0;
  return ptr;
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
  const ptr = allocUtf8(core, text);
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
  const qPtr = allocUtf8(core, payload);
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
  for (const pageInfo of pages) {
    if (!indexedPages.has(pageInfo.pageIndex)) {
      ensurePageText(pageInfo.pageIndex);
    }
  }
  const hits = querySearchIndex(core, indexHandle, query, options);
  const matches = hits
    .map((hit) => {
      const pageInfo = pages[hit.pageIndex];
      if (!pageInfo) return null;
      const rects = collectCharRangeRects(pdfium, docHandle, pageInfo, hit.startChar, hit.charLen);
      return rects.length > 0 ? { pageIndex: hit.pageIndex, rects } : null;
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);
  return { query: query.trim(), matches };
}
