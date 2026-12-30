import type { VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { SearchController } from "../src/controllers/search-controller.js";

describe("SearchController race safety (#283)", () => {
  it("ignores stale search response when query changes before response resolves", async () => {
    let resolveFirst!: (val: {
      query: string;
      matches: Array<{ pageIndex: number; rects: [] }>;
    }) => void;
    const engine = {
      search: vi.fn(
        () =>
          new Promise((res) => {
            resolveFirst = res;
          }),
      ),
    } as unknown as VellumEngine;

    const controller = new SearchController();
    const onUpdate = vi.fn();
    const onMatch = vi.fn();

    controller.setQuery("first");
    const run = controller.execute(engine, onUpdate, onMatch, "last");

    controller.setQuery("second");
    resolveFirst({ query: "first", matches: [{ pageIndex: 0, rects: [] }] });
    await run;

    expect(controller.query).toBe("second");
    expect(controller.matches).toEqual([]);
    expect(onMatch).not.toHaveBeenCalled();

    // Control: fresh search applies normally
    (engine.search as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      query: "second",
      matches: [{ pageIndex: 1, rects: [] }],
    });
    await controller.execute(engine, onUpdate, onMatch);
    expect(controller.query).toBe("second");
    expect(controller.matches).toHaveLength(1);
    expect(onMatch).toHaveBeenCalledTimes(1);
  });

  it("navigates only once to the last match when searching backwards (#1243)", async () => {
    const matches = [
      { pageIndex: 0, rects: [] },
      { pageIndex: 2, rects: [] },
    ];
    const engine = { search: vi.fn().mockResolvedValue({ query: "page", matches }) };
    const controller = new SearchController();
    const onMatch = vi.fn();
    controller.setQuery("page");
    await controller.execute(engine as unknown as VellumEngine, vi.fn(), onMatch, "last");
    expect(onMatch.mock.calls).toEqual([[matches[1]]]);
    expect(controller.activeIndex).toBe(1);
    expect(controller.nextMatch()).toBe(matches[0]);
  });
});
