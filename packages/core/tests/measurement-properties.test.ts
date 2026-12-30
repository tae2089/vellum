import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type MeasurementPoint,
  type MeasurementScale,
  measureDistance,
  measurePerimeter,
} from "../src/measurement.js";
import {
  assertMeasurementProperty,
  measurementPropertyFailure,
  measurementPropertyOptions,
} from "./helpers/measurement-properties.js";

const TEST_FILE = "packages/core/tests/measurement-properties.test.ts";
const COORDINATE_LIMIT = 2 ** 16;
const COORDINATE_STEPS = 16;
const MAX_SEGMENTS = 15;

// Dyadic coordinates include fractions and have exact additions/subtractions in this range.
const coordinate = fc
  .integer({
    min: -COORDINATE_LIMIT * COORDINATE_STEPS,
    max: COORDINATE_LIMIT * COORDINATE_STEPS,
  })
  .map((value) => value / COORDINATE_STEPS);
const point = fc.record({ x: coordinate, y: coordinate });
const scale = fc.record({
  pixelsPerUnit: fc.double({ min: 0.125, max: 64, noNaN: true }),
  unit: fc.constant<MeasurementScale["unit"]>("mm"),
});
const zoom = fc.double({ min: 1, max: 16, noNaN: true });
const openPath = fc
  .tuple(point, point, fc.array(point, { maxLength: MAX_SEGMENTS - 1 }))
  .map(([a, b, tail]): [MeasurementPoint, MeasurementPoint, ...MeasurementPoint[]] => [
    a,
    b,
    ...tail,
  ]);

function expectFiniteLength(value: number): void {
  expect(Number.isFinite(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(0);
}

function expectCloseLength(
  actual: number,
  expected: number,
  segments: number,
  absoluteTolerance = 0,
): void {
  expectFiniteLength(actual);
  expectFiniteLength(expected);
  // The relative term grows with the additions in a path and allows rounding in hypot/division.
  const relativeTolerance = 4 * (segments + 1) * Number.EPSILON;
  const tolerance = absoluteTolerance + relativeTolerance * Math.max(actual, expected);
  expect(
    Math.abs(actual - expected),
    `Expected ${actual} to match ${expected}`,
  ).toBeLessThanOrEqual(tolerance);
}

function scalingTolerance(pixelsPerUnit: number, segments: number): number {
  // A short segment can lose relative precision when subtracting two large scaled coordinates.
  // Bound coordinate-rounding error on both axes per segment. The zoom factor cancels with
  // pixelsPerUnit, so this term is in the output length unit even for short paths near zero.
  return (4 * Math.SQRT2 * Number.EPSILON * COORDINATE_LIMIT * segments) / pixelsPerUnit;
}

describe("measurement properties (#4310)", () => {
  const symmetry = "distance is symmetric";
  it(symmetry, () => {
    assertMeasurementProperty(
      fc.property(point, point, scale, (a, b, currentScale) => {
        const distance = measureDistance(a, b, currentScale);
        expectFiniteLength(distance);
        expect(measureDistance(b, a, currentScale)).toBe(distance);
      }),
      TEST_FILE,
      symmetry,
    );
  });

  const translation = "distance is invariant under translation";
  it(translation, () => {
    assertMeasurementProperty(
      fc.property(point, point, point, scale, (a, b, offset, currentScale) => {
        const translated = (p: MeasurementPoint) => ({ x: p.x + offset.x, y: p.y + offset.y });
        const distance = measureDistance(a, b, currentScale);
        expectFiniteLength(distance);
        expect(measureDistance(translated(a), translated(b), currentScale)).toBe(distance);
      }),
      TEST_FILE,
      translation,
    );
  });

  const reversal = "reversing an open path preserves its perimeter";
  it(reversal, () => {
    assertMeasurementProperty(
      fc.property(openPath, scale, (path, currentScale) => {
        expectCloseLength(
          measurePerimeter(path.toReversed(), currentScale),
          measurePerimeter(path, currentScale),
          path.length - 1,
        );
      }),
      TEST_FILE,
      reversal,
    );
  });

  const scaling = "scaling coordinates and pixels per unit preserves measured lengths";
  it(scaling, () => {
    assertMeasurementProperty(
      fc.property(openPath, scale, zoom, (path, currentScale, factor) => {
        const zoomed = (p: MeasurementPoint) => ({ x: p.x * factor, y: p.y * factor });
        const zoomedScale = { ...currentScale, pixelsPerUnit: currentScale.pixelsPerUnit * factor };
        const [a, b] = path;
        const segments = path.length - 1;
        expectCloseLength(
          measureDistance(zoomed(a), zoomed(b), zoomedScale),
          measureDistance(a, b, currentScale),
          1,
          scalingTolerance(currentScale.pixelsPerUnit, 1),
        );
        expectCloseLength(
          measurePerimeter(path.map(zoomed), zoomedScale),
          measurePerimeter(path, currentScale),
          segments,
          scalingTolerance(currentScale.pixelsPerUnit, segments),
        );
      }),
      TEST_FILE,
      scaling,
    );
  });

  it("keeps zero-length and fractional-coordinate control cases", () => {
    const a = { x: 1.25, y: -2.5 };
    const b = { x: 2, y: -1.5 };
    const c = { x: 3.5, y: -1.5 };
    const currentScale: MeasurementScale = { pixelsPerUnit: 2.5, unit: "mm" };
    expect(measureDistance(a, a, currentScale)).toBe(0);
    expect(measurePerimeter([], currentScale)).toBe(0);
    expect(measurePerimeter([a], currentScale)).toBe(0);
    expect(measurePerimeter([a, a, a], currentScale)).toBe(0);
    expectCloseLength(measureDistance(a, b, currentScale), 0.5, 1);
    expectCloseLength(measurePerimeter([a, b, c], currentScale), 1.1, 2);
  });

  const diagnostics = "shrinks and replays a deliberately asymmetric distance";
  it(diagnostics, () => {
    const faultyDistance = (a: MeasurementPoint, b: MeasurementPoint) => b.x - a.x;
    const property = fc.property(
      point,
      point,
      (a, b) => faultyDistance(a, b) === faultyDistance(b, a),
    );
    const result = fc.check(property, measurementPropertyOptions);
    if (!result.failed || result.counterexample === null) {
      throw new Error("Expected a counterexample for the faulty distance");
    }
    expect(result.numShrinks).toBeGreaterThan(0);
    const [a, b] = result.counterexample;
    expect([a.y, b.y]).toEqual([0, 0]);
    expect(Math.min(Math.abs(a.x), Math.abs(b.x))).toBe(0);
    expect(Math.abs(a.x - b.x)).toBe(1 / COORDINATE_STEPS);

    const replayed = fc.check(property, {
      ...measurementPropertyOptions,
      seed: result.seed,
      path: result.counterexamplePath,
      endOnFailure: true,
    });
    expect(replayed.failed).toBe(true);
    expect(replayed.counterexample).toEqual(result.counterexample);
    expect(() => assertMeasurementProperty(property, TEST_FILE, diagnostics)).toThrow(
      fc.stringify(result.counterexample),
    );
    const report = measurementPropertyFailure(result, TEST_FILE, diagnostics);
    expect(report).toContain(`seed ${measurementPropertyOptions.seed}`);
    expect(report).toContain(fc.stringify(result.counterexample));
    expect(report).toContain(`VELLUM_MEASUREMENT_SHRINK_PATH='${result.counterexamplePath}'`);
    expect(report).toContain(`pnpm exec vitest run '${TEST_FILE}' -t '${diagnostics}'`);
  });
});
