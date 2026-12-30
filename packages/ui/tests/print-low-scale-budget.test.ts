import type { PageInfo } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  estimatePagePixels,
  estimatePrintPixelUsage,
} from "../src/controllers/print-pixel-budget.js";
import { resolveBudgetPlan, validateRangeInput } from "../src/controllers/print-plan.js";

const pages: PageInfo[] = [100, 200].map((size, pageIndex) => ({
  pageIndex,
  width: size,
  height: size,
  rotation: 0,
}));
const selection = [0, 1];
const requestedScale = 0.2;

describe("print budgets below the configured downscale floor (#4186)", () => {
  it.each([
    { maxTotalPixels: 400, maxPagePixels: 2000 },
    { maxTotalPixels: 2200, maxPagePixels: 400 },
  ])("uses the same floor for estimates, range validation and plans with %j", (limits) => {
    const pixelBudget = { ...limits, minScale: 0.25 };
    const estimate = estimatePrintPixelUsage(pages, 2, selection, requestedScale, 0, pixelBudget);
    expect(estimate).toMatchObject({
      exceedsBudget: true,
      minScale: requestedScale,
      recommendedScale: requestedScale,
      canFitByDownscale: false,
      suggestedRangeAtRequestedScale: "1",
      maxPagesAtMinScale: 1,
    });

    const rangeOptions = { estimate, pages, rotation: 0 as const };
    expect(validateRangeInput("1", rangeOptions)).toMatchObject({ pageIndices: [0], error: "" });
    expect(validateRangeInput("2", rangeOptions).error).not.toBe("");

    for (const decision of [undefined, { strategy: "range" as const, pageIndices: selection }]) {
      const plan = resolveBudgetPlan(pages, 2, selection, requestedScale, 0, estimate, decision, {
        pixelBudget,
      });
      expect(plan).toEqual({
        pageIndices: [0],
        appliedScale: requestedScale,
        partialReason: "pixel-budget",
      });
      const pixels = estimatePagePixels(pages[0], plan?.appliedScale ?? NaN, 0);
      expect(pixels).toBe(400);
      expect(pixels).toBeLessThanOrEqual(limits.maxTotalPixels);
      expect(pixels).toBeLessThanOrEqual(limits.maxPagePixels);
    }
  });

  it.each(["downscale", "range"] as const)(
    "retains a lower explicit %s scale when capping pages",
    (strategy) => {
      const estimate = estimatePrintPixelUsage(pages, 2, selection, requestedScale, 0, {
        maxTotalPixels: 400,
        minScale: 0.25,
      });
      const plan = resolveBudgetPlan(
        pages,
        2,
        selection,
        requestedScale,
        0,
        estimate,
        { strategy, scale: 0.1 },
        { pixelBudget: { maxTotalPixels: 400, minScale: 0.25 } },
      );
      expect(plan).toEqual({ pageIndices: [0], appliedScale: 0.1, partialReason: "pixel-budget" });
    },
  );
});
