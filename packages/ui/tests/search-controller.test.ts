import { describe, expect, it } from "vitest";
import { SearchController } from "../src/controllers/search-controller.js";

describe("SearchController", () => {
  it("tracks search results, wraps next/prev navigation, and filters by page", () => {
    const ctrl = new SearchController();
    expect(ctrl.total).toBe(0);
    expect(ctrl.nextMatch()).toBeNull();

    const first = ctrl.setResult({
      query: "페이지",
      matches: [
        { pageIndex: 0, rects: [{ left: 0.1, top: 0.1, width: 0.1, height: 0.03 }] },
        { pageIndex: 1, rects: [{ left: 0.2, top: 0.2, width: 0.1, height: 0.03 }] },
        { pageIndex: 1, rects: [{ left: 0.3, top: 0.3, width: 0.1, height: 0.03 }] },
      ],
    });

    expect(first?.pageIndex).toBe(0);
    expect(ctrl.activeIndex).toBe(0);
    expect(ctrl.getMatchesForPage(1).map((m) => m.globalIndex)).toEqual([1, 2]);

    expect(ctrl.nextMatch()?.pageIndex).toBe(1);
    expect(ctrl.activeIndex).toBe(1);

    expect(ctrl.nextMatch()?.pageIndex).toBe(1);
    expect(ctrl.activeIndex).toBe(2);

    expect(ctrl.nextMatch()?.pageIndex).toBe(0);
    expect(ctrl.activeIndex).toBe(0);

    expect(ctrl.prevMatch()?.pageIndex).toBe(1);
    expect(ctrl.activeIndex).toBe(2);

    ctrl.clear();
    expect(ctrl.total).toBe(0);
    expect(ctrl.activeIndex).toBe(-1);
    expect(ctrl.hasSearched).toBe(false);
  });

  it("toggles wholeWord and regex options and forwards them to engine.search", async () => {
    const ctrl = new SearchController();
    let capturedOpts: unknown;
    const mockEngine = {
      async search(query: string, opts?: unknown) {
        capturedOpts = opts;
        return { query, matches: [] };
      },
    };

    expect(ctrl.toggleWholeWord()).toBe(true);
    expect(ctrl.toggleRegex()).toBe(true);
    ctrl.query = "token-\\d+";
    await ctrl.execute(
      mockEngine as never,
      () => undefined,
      () => undefined,
    );
    expect(capturedOpts).toEqual({ wholeWord: true, regex: true });
  });
});
