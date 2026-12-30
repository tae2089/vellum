import type { PrintPageInfo } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { estimatePrintPixelUsage } from "../src/controllers/print-pixel-budget.js";
import { resolveBudgetPlan, resolvePrintPageIndices } from "../src/controllers/print-plan.js";

function paperPage(pageIndex: number, sourcePageIndex: number): PrintPageInfo {
  return { pageIndex, sourcePageIndex, width: 100, height: 100, rotation: 0 };
}

describe("repeat print requests (#4188)", () => {
  it.each([
    { kind: "regular PDF", paper: undefined },
    { kind: "one-to-one layout", paper: [paperPage(0, 0), paperPage(1, 1)] },
  ])("preserves first-occurrence order in a $kind", ({ paper }) => {
    expect(resolvePrintPageIndices(2, [1, 0, 1, 0], paper)).toEqual([1, 0]);
    expect(resolvePrintPageIndices(2, [0, 0], paper)).toEqual([0]);
  });

  it("retains each paper page from an expanded screen page in layout order", () => {
    const paper = [
      paperPage(0, 0),
      paperPage(1, 0),
      paperPage(2, 1),
      paperPage(3, 2),
      paperPage(4, 2),
    ];
    expect(resolvePrintPageIndices(3, [2, 0, 2, 0], paper)).toEqual([3, 4, 0, 1]);
  });

  it("applies the same repeat policy to a full-document budget range callback", () => {
    const pages = [paperPage(0, 0), paperPage(1, 1)];
    const requested = [0, 1];
    const estimate = estimatePrintPixelUsage(pages, 2, requested, 1, 0, { maxTotalPixels: 10_000 });
    const plan = resolveBudgetPlan(pages, 2, requested, 1, 0, estimate, {
      strategy: "range",
      pageIndices: [1, 1],
    });
    expect(plan).toEqual({ pageIndices: [1], appliedScale: 1, partialReason: "page-range" });
  });
});
