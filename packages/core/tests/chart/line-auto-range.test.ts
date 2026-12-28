import { expect, test } from "vitest";
import { computeAxisRange } from "../../src/adapters/office-chart-axes.js";

function axis(values: number[], type: "line" | "bar", min?: number) {
  return computeAxisRange(
    [{ name: "Trend", categories: [], values }],
    false,
    false,
    type,
    min === undefined ? undefined : { min },
  );
}

test("#2920 scales a narrow positive line range around the data", () => {
  const range = axis([1001, 1003, 1002, 1005], "line");
  expect(range.minVal).toBeGreaterThan(995);
  expect(range.minVal).toBeLessThanOrEqual(1001);
  expect(range.maxVal).toBe(1005);
});

test("#2920 preserves explicit minima, column baselines, and broad or mixed-sign ranges", () => {
  const fixedMinimum = axis([1001, 1005], "line", 0);
  expect(fixedMinimum.minVal).toBe(0);
  expect(fixedMinimum.maxVal).toBeGreaterThan(1005);
  expect(axis([1001, 1005], "bar")).toEqual({ minVal: 0, maxVal: 1005 });
  expect(axis([70, 100], "line")).toEqual({ minVal: 0, maxVal: 100 });
  expect(axis([-2, 8], "line")).toEqual({ minVal: -2, maxVal: 8 });
});
