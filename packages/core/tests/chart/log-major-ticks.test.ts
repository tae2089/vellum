import { expect, test } from "vitest";
import {
  formatValueAxisTick,
  valueAxisTicks,
} from "../../src/adapters/office-chart/value-axis-ticks.js";

test("#3383 chooses powers of each logarithm base inside the saved bounds", () => {
  expect(valueAxisTicks({ minVal: 1, maxVal: 10000, logBase: 10 }).values).toEqual([
    1, 10, 100, 1000, 10000,
  ]);
  expect(valueAxisTicks({ minVal: 3, maxVal: 50, logBase: 2 }).values).toEqual([4, 8, 16, 32]);
  const fraction = valueAxisTicks({ minVal: 0.001, maxVal: 100, logBase: 10 });
  expect(
    fraction.values.map((v) =>
      formatValueAxisTick(v, fraction.step, { logBase: 10 }, false, undefined),
    ),
  ).toEqual(["0.001", "0.01", "0.1", "1", "10", "100"]);
});

test("#3383 leaves the usual linear ticks and bounds logarithmic work", () => {
  expect(valueAxisTicks({ minVal: 0, maxVal: 8 }).values).toEqual([0, 4, 8]);
  const values = valueAxisTicks({ minVal: 1e-260, maxVal: 1e260, logBase: 10 }).values;
  expect(values.length).toBeLessThanOrEqual(64);
  expect(values).toContain(1);
  expect(values.every(Number.isFinite)).toBe(true);
});
