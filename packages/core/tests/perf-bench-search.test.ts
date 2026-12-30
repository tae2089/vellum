import { describe, expect, it } from "vitest";
import { formatShareableBenchReport } from "../../../scripts/format-bench-share.mjs";
import {
  checkBenchmarkSearch,
  locateBenchmarkSearchPage,
} from "../../../scripts/perf-bench-search.mjs";

describe("benchmark search verification #4281", () => {
  it("accepts exactly one result on the expected page", () => {
    expect(checkBenchmarkSearch(499, [499])).toEqual({
      valid: true,
      expectedPageIndex: 499,
      matchedPageIndices: [499],
    });
  });

  it.each([{ pages: [] }, { pages: [498] }, { pages: [499, 499] }, { pages: [499, 500] }])(
    "rejects missing, wrong, or duplicate results $pages",
    ({ pages }) => {
      expect(checkBenchmarkSearch(499, pages).valid).toBe(false);
    },
  );

  it("derives the expected layout page independently from search results", async () => {
    const locate = (texts: string[]) =>
      locateBenchmarkSearchPage(
        { getPageText: async (pageIndex: number) => ({ fullText: texts[pageIndex] }) },
        texts.length,
        "최종검색타겟",
      );
    expect(await locate(["before", "최종검색타겟", "after"])).toBe(1);
    expect(await locate(["before", "after"])).toBeNull();
    expect(await locate(["최종검색타겟", "최종검색타겟"])).toBeNull();
    expect(await locate(["최종검색타겟 최종검색타겟"])).toBeNull();
    expect(checkBenchmarkSearch(null, []).valid).toBe(false);
  });

  it("exports an invalid status without exporting metrics from that benchmark", () => {
    const report = formatShareableBenchReport({
      results: [{ browser: "chromium", invalidSearch: true, pdf500: { ttfpMs: 5 } }],
    });
    expect(report.entries).toEqual([
      { scenario: "chromium", metric: "status", unit: "flag", value: 0, status: "invalid_search" },
    ]);
  });
});
