import { describe, expect, it } from "vitest";
import {
  type CanvasLike,
  DEFAULT_MAX_CACHED_PAGES,
  PageCacheController,
} from "../src/controllers/page-cache-controller.js";

function makeCanvas(width = 800, height = 1000): CanvasLike {
  return { width, height };
}

describe("PageCacheController", () => {
  it("defaults to a cache cap between 12 and 16 pages", () => {
    const cache = new PageCacheController();
    expect(DEFAULT_MAX_CACHED_PAGES).toBeGreaterThanOrEqual(12);
    expect(DEFAULT_MAX_CACHED_PAGES).toBeLessThanOrEqual(16);
    expect(cache.limit).toBe(DEFAULT_MAX_CACHED_PAGES);
  });

  it("evicts least-recently-used pages and releases canvas backing memory", () => {
    const cache = new PageCacheController(3);
    const c0 = makeCanvas();
    const c1 = makeCanvas();
    const c2 = makeCanvas();
    const c3 = makeCanvas();

    expect(cache.markRendered(0, c0)).toEqual([]);
    expect(cache.markRendered(1, c1)).toEqual([]);
    expect(cache.markRendered(2, c2)).toEqual([]);
    expect(cache.size()).toBe(3);

    const evicted = cache.markRendered(3, c3);
    expect(evicted).toEqual([0]);
    expect(cache.has(0)).toBe(false);
    expect(c0).toEqual({ width: 0, height: 0 });
    expect(c3).toEqual({ width: 800, height: 1000 });
    expect(cache.size()).toBe(3);
  });

  it("refreshes recency on touch so active pages survive eviction", () => {
    const cache = new PageCacheController(3);
    const c0 = makeCanvas();
    const c1 = makeCanvas();
    const c2 = makeCanvas();
    const c3 = makeCanvas();

    cache.markRendered(0, c0);
    cache.markRendered(1, c1);
    cache.markRendered(2, c2);
    cache.touch(0);

    const evicted = cache.markRendered(3, c3);
    expect(evicted).toEqual([1]);
    expect(cache.has(0)).toBe(true);
    expect(cache.has(1)).toBe(false);
    expect(c1).toEqual({ width: 0, height: 0 });
    expect(c0).toEqual({ width: 800, height: 1000 });
  });

  it("supports shrinking limit, removing entries, and clearing all canvases", () => {
    const cache = new PageCacheController(4);
    const c0 = makeCanvas();
    const c1 = makeCanvas();
    const c2 = makeCanvas();

    cache.markRendered(0, c0);
    cache.markRendered(1, c1);
    cache.markRendered(2, c2);

    expect(cache.setLimit(2)).toEqual([0]);
    expect(c0).toEqual({ width: 0, height: 0 });

    cache.remove(1);
    expect(c1).toEqual({ width: 0, height: 0 });
    expect(cache.size()).toBe(1);

    cache.clear();
    expect(c2).toEqual({ width: 0, height: 0 });
    expect(cache.size()).toBe(0);
  });
});
