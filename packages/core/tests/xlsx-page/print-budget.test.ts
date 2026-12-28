import { expect, test } from "vitest";
import { estimatePrintPixelUsage } from "../../../ui/src/controllers/print-pixel-budget.js";
import { validateRangeInput } from "../../../ui/src/controllers/print-plan.js";
import type { PageInfo } from "../../src/types.js";

const pages: PageInfo[] = [
  { pageIndex: 0, width: 2500, height: 1800, rotation: 0 },
  { pageIndex: 1, width: 600, height: 800, rotation: 0 },
];

test("print budgets report the violated per-page limit and never suggest that page #2948", () => {
  const estimate = estimatePrintPixelUsage(pages, 2, [0, 1], 2, 0);
  const opts = { estimate, pages, rotation: 0 as const };
  expect(estimate.estimatedTotalPixels).toBeLessThan(estimate.maxTotalPixels);
  expect(validateRangeInput("1", opts).error).toContain("16.0MP per-page limit");
  expect(validateRangeInput("1", { ...opts, locale: "ko" }).error).toContain("한 쪽 상한");
  expect(validateRangeInput("2", opts).pageIndices).toEqual([1]);
  expect(estimate.suggestedRangeAtRequestedScale).toBe("2");
  expect(estimatePrintPixelUsage(pages, 2, [0], 2, 0).suggestedRangeAtRequestedScale).toBe("");
});
