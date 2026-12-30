import type { PageInfo, ViewerState } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  computePageScrollTop,
  estimatePageAtScrollTop,
} from "../src/components/viewer-viewport.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import {
  MAX_CACHED_METADATA_PAGES,
  MAX_CACHED_THUMBS,
  pruneMetadataMap,
  pruneThumbMap,
  renderSlotWithEngine,
  setBoundedMetadata,
} from "../src/controllers/viewport-cache-helpers.js";

describe("Phase 31 Batch 21 — Viewport, Cache & O(1) Controller Perf", () => {
  it("#414: SearchController and AnnotationController serve per-page lookups from O(1) Maps", () => {
    const search = new SearchController();
    search.setResult({
      query: "vellum",
      matches: [
        { pageIndex: 0, rects: [{ left: 0, top: 0, width: 0.1, height: 0.1 }] },
        { pageIndex: 2, rects: [{ left: 0.2, top: 0.2, width: 0.1, height: 0.1 }] },
        { pageIndex: 2, rects: [{ left: 0.3, top: 0.3, width: 0.1, height: 0.1 }] },
      ],
    });
    expect(search.getMatchesForPage(2).map((m) => m.globalIndex)).toEqual([1, 2]);
    expect(search.getMatchesForPage(1)).toEqual([]);
    search.clear();
    expect(search.getMatchesForPage(2)).toEqual([]);

    const annot = new AnnotationController();
    annot.annotations = [
      {
        id: "a1",
        pageIndex: 1,
        rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
        color: { r: 255, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: "2026-01-01T00:00:00Z",
        kind: { type: "note", contents: "hi" },
      },
      {
        id: "a2",
        pageIndex: 3,
        rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
        color: { r: 0, g: 0, b: 255, a: 255 },
        author: null,
        createdAt: "2026-01-01T00:00:00Z",
        kind: { type: "note", contents: "there" },
      },
    ];
    expect(annot.getForPage(1).map((a) => a.id)).toEqual(["a1"]);
    expect(annot.getForPage(3).map((a) => a.id)).toEqual(["a2"]);
    expect(annot.getForPage(0)).toEqual([]);

    // Invalidate when array reference changes
    annot.annotations = [...annot.annotations.slice(1)];
    expect(annot.getForPage(1)).toEqual([]);
    expect(annot.getForPage(3).map((a) => a.id)).toEqual(["a2"]);
  });

  it("#392: prefix-sum height lookup and O(log N) binary search stay accurate in continuous and facing modes", () => {
    const pages: PageInfo[] = Array.from({ length: 120 }, (_, i) => ({
      pageIndex: i,
      width: 595,
      height: i % 3 === 0 ? 700 : 842,
      rotation: 0,
    }));
    const state: ViewerState = {
      loaded: true,
      loading: false,
      loadProgress: null,
      error: null,
      errorCode: null,
      document: {
        title: "big",
        mimeType: "application/pdf",
        pageCount: pages.length,
        pages,
        outline: [],
      },
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      crossOriginIsolated: true,
    };

    const topP50 = computePageScrollTop(50, pages, 1, 0, "continuous");
    expect(estimatePageAtScrollTop(topP50, 800, pages, state, "continuous")).toBe(50);

    const topFacing41 = computePageScrollTop(41, pages, 1, 0, "facing");
    expect(estimatePageAtScrollTop(topFacing41, 800, pages, state, "facing")).toBe(41);
  });

  it("#392: metadata and thumbnail LRU caches enforce upper bounds while protecting visible pages", () => {
    const meta = new Map<number, string>();
    const visible = new Set<number>([0, 1]);
    for (let i = 0; i < MAX_CACHED_METADATA_PAGES + 10; i++) {
      setBoundedMetadata(meta, i, `p${i}`, MAX_CACHED_METADATA_PAGES, visible);
    }
    expect(meta.size).toBe(MAX_CACHED_METADATA_PAGES);
    expect(meta.has(0)).toBe(true);
    expect(meta.has(1)).toBe(true);
    expect(meta.has(2)).toBe(false);

    pruneMetadataMap(meta, 10, new Set([0]));
    expect(meta.size).toBe(10);
    expect(meta.has(0)).toBe(true);

    const thumbs = new Map<number, HTMLCanvasElement>();
    for (let i = 0; i < MAX_CACHED_THUMBS + 5; i++) {
      const c = {
        width: 100,
        height: 140,
        dataset: { renderedPage: String(i) },
      } as unknown as HTMLCanvasElement;
      thumbs.set(i, c);
    }
    const evicted = thumbs.get(0);
    pruneThumbMap(thumbs, MAX_CACHED_THUMBS);
    expect(thumbs.size).toBe(MAX_CACHED_THUMBS);
    expect(evicted?.width).toBe(0);
    expect(evicted?.height).toBe(0);
  });

  it("#386: renderSlotWithEngine switches to renderPageTiles at zoom >= 2.5", async () => {
    const viewport = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
      }),
    };
    const slot = {
      closest: (sel: string) => (sel === ".viewport" ? viewport : null),
      querySelector: () => null,
      getBoundingClientRect: () => ({
        left: 0,
        top: -100,
        right: 1500,
        bottom: 2000,
        width: 1500,
        height: 2100,
      }),
    } as unknown as HTMLElement;
    const canvas = {} as HTMLCanvasElement;

    const renderPage = vi.fn(async () => undefined);
    const renderPageTiles = vi.fn(async () => 4);
    const ac = new AbortController();

    await renderSlotWithEngine(
      { getState: () => ({ zoom: 2.5 }), renderPage, renderPageTiles },
      0,
      slot,
      canvas,
      ac.signal,
    );
    expect(renderPageTiles).toHaveBeenCalledTimes(1);
    expect(renderPage).not.toHaveBeenCalled();

    await renderSlotWithEngine(
      { getState: () => ({ zoom: 1.5 }), renderPage, renderPageTiles },
      0,
      slot,
      canvas,
      ac.signal,
    );
    expect(renderPage).toHaveBeenCalledTimes(1);
  });
});
