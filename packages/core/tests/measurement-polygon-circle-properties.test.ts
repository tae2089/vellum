import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type MeasurementPoint, measurePolygonArea } from "../src/measurement.js";
import { type ArcRadiusResult, measureArcRadius } from "../src/measurement-cad.js";
import {
  assertMeasurementProperty,
  measurementPropertyFailure,
  measurementPropertyOptions,
} from "./helpers/measurement-properties.js";

const TEST_FILE = "packages/core/tests/measurement-polygon-circle-properties.test.ts";
const GRID = 8;
const coordinate = fc.integer({ min: -32_768, max: 32_768 }).map((value) => value / GRID);
const point = fc.record({ x: coordinate, y: coordinate });
const positiveStep = fc.integer({ min: 1, max: 1024 }).map((value) => value / GRID);
const enlargement = fc.integer({ min: 4, max: 32 }).map((value) => value / 2);
const scale = fc.integer({ min: 1, max: 32 }).map((value) => ({
  pixelsPerUnit: value / 4,
  unit: "mm" as const,
}));

const heights = fc.record({ upper: positiveStep, lower: positiveStep });
// Strictly increasing x, one chain above and one below the baseline, and vertical joins
// at the ends make a simple polygon. Shrinks keep positive gaps/heights and at least two columns.
const polygon = fc
  .record({
    origin: point,
    first: heights,
    following: fc.array(fc.record({ width: positiveStep, heights }), {
      minLength: 1,
      maxLength: 11,
    }),
  })
  .map(({ origin, first, following }) => {
    const upper = [{ x: origin.x, y: origin.y + first.upper }];
    const lower = [{ x: origin.x, y: origin.y - first.lower }];
    let x = origin.x;
    let prevHeight = first.upper + first.lower;
    let area = 0;
    for (const { width, heights } of following) {
      x += width;
      upper.push({ x, y: origin.y + heights.upper });
      lower.push({ x, y: origin.y - heights.lower });
      // Independent area oracle: integrate the gap as a sum of trapezoids.
      const height = heights.upper + heights.lower;
      area += (width * (prevHeight + height)) / 2;
      prevHeight = height;
    }
    return { vertices: upper.concat(lower.reverse()), area };
  });

const angularOffset = fc.integer({ min: -3, max: 3 }).map((step) => (step * Math.PI) / 36);
interface CircleFixture {
  center: MeasurementPoint;
  radius: number;
  rotation: number;
  offsets: [number, number, number];
}

const circle: fc.Arbitrary<CircleFixture> = fc.record({
  center: point,
  radius: positiveStep,
  rotation: fc.integer({ min: -24, max: 24 }).map((step) => (step * Math.PI) / 24),
  // The three 120° sectors have offsets of at most 15°. Their angles stay distinct on shrink.
  offsets: fc.tuple(angularOffset, angularOffset, angularOffset),
});

function circlePoints({ center, radius, rotation, offsets }: CircleFixture) {
  const at = (slot: number, offset: number): MeasurementPoint => {
    const angle = rotation + (slot * 2 * Math.PI) / 3 + offset;
    return {
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    };
  };
  return [at(0, offsets[0]), at(1, offsets[1]), at(2, offsets[2])] as const;
}

const permutations = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
] as const;

function numericallyEqual(
  actual: number,
  expected: number,
  magnitude = Math.abs(expected),
): boolean {
  // The unit floor provides an absolute tolerance near zero. Scaling by the problem magnitude
  // allows rounding at larger values, including subtracting nearby circle points far from zero.
  const tolerance = 64 * Number.EPSILON * Math.max(1, magnitude);
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function expectSameArea(actual: number, expected: number): void {
  expect(numericallyEqual(actual, expected), `Expected area ${expected}, received ${actual}`).toBe(
    true,
  );
}

function isExpectedCircle(
  actual: ArcRadiusResult | null,
  center: MeasurementPoint,
  radius: number,
): boolean {
  const magnitude = Math.max(Math.abs(center.x), Math.abs(center.y), radius);
  return (
    actual !== null &&
    numericallyEqual(actual.center.x, center.x, magnitude) &&
    numericallyEqual(actual.center.y, center.y, magnitude) &&
    numericallyEqual(actual.radius, radius, magnitude)
  );
}

function translated(p: MeasurementPoint, offset: MeasurementPoint): MeasurementPoint {
  return { x: p.x + offset.x, y: p.y + offset.y };
}

function hasTranslatedCircle(
  fixture: CircleFixture,
  offset: MeasurementPoint,
  movePoint = translated,
): boolean {
  const [a, b, c] = circlePoints(fixture);
  return isExpectedCircle(
    measureArcRadius(movePoint(a, offset), movePoint(b, offset), movePoint(c, offset)),
    translated(fixture.center, offset),
    fixture.radius,
  );
}

function checkMutant<Ts extends unknown[]>(property: fc.IProperty<Ts>, name: string): Ts {
  const result = fc.check(property, measurementPropertyOptions);
  if (!result.failed || result.counterexample === null) {
    throw new Error(`Expected a counterexample for ${name}`);
  }
  expect(result.numShrinks).toBeGreaterThan(0);
  const replay = fc.check(property, {
    ...measurementPropertyOptions,
    seed: result.seed,
    path: result.counterexamplePath,
    endOnFailure: true,
  });
  expect(replay.failed).toBe(true);
  expect(replay.counterexample).toEqual(result.counterexample);

  const failure = measurementPropertyFailure(result, TEST_FILE, name);
  expect(failure).toContain(`VELLUM_MEASUREMENT_SHRINK_PATH='${result.counterexamplePath}'`);
  expect(failure).toContain(`pnpm exec vitest run '${TEST_FILE}' -t '${name}'`);
  expect(() => assertMeasurementProperty(property, TEST_FILE, name)).toThrow(
    fc.stringify(result.counterexample),
  );
  return result.counterexample;
}

describe("measurement polygon and circle properties (#4311)", () => {
  const reordering = "cyclic shifts and reversal preserve polygon area";
  it(reordering, () => {
    assertMeasurementProperty(
      fc.property(polygon, scale, ({ vertices, area }, currentScale) => {
        const expected = area / currentScale.pixelsPerUnit ** 2;
        expectSameArea(measurePolygonArea(vertices, currentScale), expected);
        for (let start = 0; start < vertices.length; start++) {
          const rotated = vertices.slice(start).concat(vertices.slice(0, start));
          expectSameArea(measurePolygonArea(rotated, currentScale), expected);
          expectSameArea(measurePolygonArea(rotated.reverse(), currentScale), expected);
        }
      }),
      TEST_FILE,
      reordering,
    );
  });

  const scaling = "scaling polygon coordinates scales area by the square of the factor";
  it(scaling, () => {
    assertMeasurementProperty(
      fc.property(polygon, scale, enlargement, ({ vertices, area }, currentScale, factor) => {
        const scaled = vertices.map(({ x, y }) => ({ x: x * factor, y: y * factor }));
        expectSameArea(
          measurePolygonArea(scaled, currentScale),
          (area * factor ** 2) / currentScale.pixelsPerUnit ** 2,
        );
      }),
      TEST_FILE,
      scaling,
    );
  });

  const permutation = "all point permutations retain the known circumcircle";
  it(permutation, () => {
    assertMeasurementProperty(
      fc.property(circle, (fixture) => {
        const points = circlePoints(fixture);
        // A different point order can select a different arc along the same circle.
        for (const [a, b, c] of permutations) {
          const actual = measureArcRadius(points[a], points[b], points[c]);
          expect(
            isExpectedCircle(actual, fixture.center, fixture.radius),
            `permutation ${a},${b},${c}`,
          ).toBe(true);
        }
      }),
      TEST_FILE,
      permutation,
    );
  });

  const translation = "translating a circle moves both center coordinates and keeps its radius";
  it(translation, () => {
    assertMeasurementProperty(
      fc.property(circle, point, (fixture, offset) => hasTranslatedCircle(fixture, offset)),
      TEST_FILE,
      translation,
    );
  });

  it("classifies collinear and repeated points separately", () => {
    const a = { x: 1.25, y: -3.5 };
    const b = { x: 2.5, y: -1 };
    const c = { x: 3.75, y: 1.5 };
    expect(measureArcRadius(a, b, c)).toBeNull();
    expect(measureArcRadius(a, a, b)).toBeNull();
    expect(measureArcRadius(a, a, a)).toBeNull();
    expect(measurePolygonArea([a, b, c])).toBe(0);
  });

  const linearMutant = "shrinks and replays a linear polygon area multiplier";
  it(linearMutant, () => {
    const property = fc.property(polygon, enlargement, ({ vertices, area }, factor) => {
      const faultyArea = measurePolygonArea(vertices) * factor;
      return numericallyEqual(faultyArea, area * factor ** 2);
    });
    const [{ vertices, area }, factor] = checkMutant(property, linearMutant);
    expect(factor).toBe(2);
    expect(vertices).toHaveLength(4);
    expect(area).toBe(2 / GRID ** 2);
  });

  const oneAxisMutant = "shrinks and replays a one-axis circle shift";
  it(oneAxisMutant, () => {
    const shiftXOnly = (p: MeasurementPoint, offset: MeasurementPoint): MeasurementPoint => ({
      x: p.x + offset.x,
      y: p.y,
    });
    const property = fc.property(circle, point, (fixture, offset) =>
      hasTranslatedCircle(fixture, offset, shiftXOnly),
    );
    const [fixture, offset] = checkMutant(property, oneAxisMutant);
    expect(fixture.center).toEqual({ x: 0, y: 0 });
    expect(fixture.radius).toBe(1 / GRID);
    expect(offset.x).toBe(0);
    expect(Math.abs(offset.y)).toBe(1 / GRID);
  });
});
