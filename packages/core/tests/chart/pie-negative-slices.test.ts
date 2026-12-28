import { expect, test } from "vitest";
import { computePieGeometry } from "../../src/adapters/office-chart-geometry.js";

test("#2914 negative slices contribute their magnitude but retain the raw value", () => {
  const series = [{ name: "Sales", categories: ["A", "B", "C", "D"], values: [4, -2, 3, 5] }];
  const geom = computePieGeometry({ type: "pie", series }, { x: 0, y: 0, w: 400, h: 260 });
  const second = geom?.slices[1];
  expect(second?.rawValue).toBe(-2);
  expect(second?.sliceAngle).toBeCloseTo((2 * Math.PI * 2) / 14);
  expect(geom?.slices[0]?.sliceAngle).toBeCloseTo((2 * Math.PI * 4) / 14);
});
