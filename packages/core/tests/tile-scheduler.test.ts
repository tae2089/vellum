import { describe, expect, it, vi } from "vitest";
import {
  computeVisibleTiles,
  shouldUseTiledRendering,
  TileLruCache,
} from "../src/tile-scheduler.js";

describe("tile-scheduler", () => {
  it("enables tiled rendering at high zoom levels", () => {
    expect(shouldUseTiledRendering(1.0)).toBe(false);
    expect(shouldUseTiledRendering(2.0)).toBe(false);
    expect(shouldUseTiledRendering(2.5)).toBe(true);
    expect(shouldUseTiledRendering(4.0)).toBe(true);
    expect(shouldUseTiledRendering(1.5, 1.5)).toBe(true);
  });

  it("culls tiles outside viewport at 400% zoom and respects overscan", () => {
    // 400% A4 page ~2380 x 3368 px
    const tight = computeVisibleTiles(
      0,
      2380,
      3368,
      { scrollLeft: 512, scrollTop: 1024, width: 512, height: 512 },
      4,
      { tileSize: 512, overscan: 0 },
    );
    expect(tight).toHaveLength(1);
    expect(tight[0]).toMatchObject({ col: 1, row: 2, x: 512, y: 1024, width: 512, height: 512 });

    const withOverscan = computeVisibleTiles(
      0,
      2380,
      3368,
      { scrollLeft: 512, scrollTop: 1024, width: 512, height: 512 },
      4,
      { tileSize: 512, overscan: 1 },
    );
    expect(withOverscan).toHaveLength(9);

    const edge = computeVisibleTiles(
      0,
      2380,
      3368,
      { scrollLeft: 2048, scrollTop: 3072, width: 512, height: 512 },
      4,
      { tileSize: 512, overscan: 0 },
    );
    expect(edge).toHaveLength(1);
    expect(edge[0]?.width).toBe(332);
    expect(edge[0]?.height).toBe(296);
  });

  it("evicts least recently used tiles and invokes onEvict", () => {
    const evicted: string[] = [];
    const onEvict = vi.fn((k: string) => evicted.push(k));
    const cache = new TileLruCache<number>(2, onEvict);

    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1); // touch a so b is oldest
    cache.set("c", 3);

    expect(cache.size).toBe(2);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("a")).toBe(true);
    expect(cache.has("c")).toBe(true);
    expect(evicted).toEqual(["b"]);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(evicted).toEqual(["b", "a", "c"]);
  });

  it("includes fractional boundary tiles at overscan 0 without adding exact integer boundary tiles (#187)", () => {
    const fractional = computeVisibleTiles(
      0,
      1024,
      1024,
      { scrollLeft: 0.5, scrollTop: 0, width: 512, height: 100 },
      3,
      { tileSize: 512, overscan: 0 },
    );
    expect(fractional.map((t) => t.col)).toEqual([0, 1]);

    const exact = computeVisibleTiles(
      0,
      1024,
      1024,
      { scrollLeft: 0, scrollTop: 0, width: 512, height: 100 },
      3,
      { tileSize: 512, overscan: 0 },
    );
    expect(exact.map((t) => t.col)).toEqual([0]);
  });
});
