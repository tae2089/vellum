import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  calibrateScaleFromReference,
  computeMeasurementValue,
  exportMeasurementsJson,
  importMeasurementsJson,
  type MeasurementItem,
  type MeasurementScale,
  type MeasurementSummaryUnit,
  type MeasurementUnit,
} from "../src/measurement.js";
import {
  compareMeasurementToReferenceScale,
  scaleToPixelsPerMm,
} from "../src/measurement-scale.js";
import {
  buildMeasurementShareSummary,
  exportMeasurementsShareSummaryJson,
} from "../src/measurement-share.js";
import { assertMeasurementProperty } from "./helpers/measurement-properties.js";

const TEST_FILE = "packages/core/tests/measurement-record-properties.test.ts";
const physicalUnits = ["mm", "cm", "m", "in", "ft"] as const;
type PhysicalUnit = (typeof physicalUnits)[number];

// Independent SI / international inch and foot definitions (NIST Handbook 44, Appendix C).
const millimetersPerUnit: Record<PhysicalUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

const coordinate = fc.integer({ min: -65_536, max: 65_536 }).map((value) => value / 16);
// JSON round-trips plain data fields. Generate ordinary objects rather than prototype variations.
const point = fc.record({ x: coordinate, y: coordinate }, { noNullPrototype: true });
const positive = fc.integer({ min: 1, max: 2048 }).map((value) => value / 8);
const measurementScale = fc.record(
  { pixelsPerUnit: positive, unit: fc.constantFrom<MeasurementUnit>(...physicalUnits, "px") },
  { noNullPrototype: true },
);
const metadata = fc.record({
  pageIndex: fc.nat({ max: 8 }),
  scale: measurementScale,
  label: fc.option(
    fc.oneof(
      fc.string({ maxLength: 20 }),
      fc.constantFrom("", '실측 "북쪽"\\복도\n2층', "📏 plan"),
    ),
    { nil: undefined },
  ),
  color: fc.option(
    fc.integer({ min: 0, max: 0xffffff }).map((value) => `#${value.toString(16).padStart(6, "0")}`),
    { nil: undefined },
  ),
});

const distance = fc.record({
  kind: fc.constant("distance" as const),
  points: fc.array(point, { minLength: 2, maxLength: 2 }),
});
const perimeter = fc.record({
  kind: fc.constant("perimeter" as const),
  points: fc.array(point, { minLength: 2, maxLength: 8 }),
});
const rectangle = fc.record({ origin: point, width: positive, height: positive });

function rectanglePoints(origin: MeasurementItem["points"][number], width: number, height: number) {
  const { x, y } = origin;
  const b = { x: x + width, y };
  const c = { x: x + width, y: y + height };
  const d = { x, y: y + height };
  return [origin, b, c, d];
}

const area = rectangle.map(({ origin, width, height }) => ({
  kind: "area" as const,
  points: rectanglePoints(origin, width, height),
}));

const documents = fc
  .tuple(
    fc.tuple(distance, metadata),
    fc.tuple(perimeter, metadata),
    fc.tuple(area, metadata),
    fc.array(fc.tuple(fc.oneof(distance, perimeter, area), metadata), { maxLength: 6 }),
  )
  .map(([line, path, polygon, extra]): MeasurementItem[] => {
    const entries = [line, path, polygon, ...extra];
    return entries.map(([geometry, { label, color, ...other }], index) => ({
      // Descending IDs make sorting by ID distinguishable from preserving document order.
      id: `measurement-${entries.length - index}`,
      ...geometry,
      ...other,
      ...(label !== undefined ? { label } : {}),
      ...(color !== undefined ? { color } : {}),
    }));
  });

const selectedDocuments = documents.chain((items) =>
  fc
    .shuffledSubarray(
      items.map(({ id }) => id),
      { minLength: 2, maxLength: items.length - 1 },
    )
    .map((ids) => ({ items, ids })),
);

function scaleFor(unit: PhysicalUnit, pixelsPerMm: number): MeasurementScale {
  return { unit, pixelsPerUnit: millimetersPerUnit[unit] * pixelsPerMm };
}

function displayUnit(item: MeasurementItem): MeasurementSummaryUnit {
  return item.kind === "area" ? `${item.scale.unit}²` : item.scale.unit;
}

function summarize(items: readonly MeasurementItem[]) {
  return {
    version: 1,
    items: items.map((item) => ({
      kind: item.kind,
      value: computeMeasurementValue(item),
      unit: displayUnit(item),
    })),
  };
}

function expectRoundoff(actual: number, expected: number): void {
  expect(Number.isFinite(actual)).toBe(true);
  expect(
    Math.abs(actual - expected),
    `Expected ${expected}, received ${actual}`,
  ).toBeLessThanOrEqual(64 * Number.EPSILON * Math.max(1, Math.abs(expected)));
}

function referenceShapes(origin: MeasurementItem["points"][number], width: number, height: number) {
  const points = rectanglePoints(origin, width, height);
  return [
    { id: "distance", kind: "distance", points: points.slice(0, 2), pixels: width, power: 1 },
    {
      id: "perimeter",
      kind: "perimeter",
      points: points.slice(0, 3),
      pixels: width + height,
      power: 1,
    },
    { id: "area", kind: "area", points, pixels: width * height, power: 2 },
  ] as const;
}

describe("measurement record properties (#4312)", () => {
  const roundTrip = "JSON preserves measurement order, metadata, and values";
  it(roundTrip, () => {
    assertMeasurementProperty(
      fc.property(documents, (items) => {
        const payload = exportMeasurementsJson(items);
        expect(JSON.parse(payload)).toStrictEqual({ version: 1, measurements: items });
        const restored = importMeasurementsJson(payload);
        expect(restored).toStrictEqual(items);
        expect(restored.map(computeMeasurementValue)).toEqual(items.map(computeMeasurementValue));
      }),
      TEST_FILE,
      roundTrip,
    );
  });

  const equivalent = "all equivalent physical calibrations match and preserve lengths and areas";
  it(equivalent, () => {
    assertMeasurementProperty(
      fc.property(rectangle, positive, ({ origin, width, height }, pixelsPerMm) => {
        const shapes = referenceShapes(origin, width, height);
        for (const unit of physicalUnits) {
          // Calibrate from a known horizontal distance expressed in the selected unit.
          const knownLength = width / pixelsPerMm / millimetersPerUnit[unit];
          const edgeEnd = { x: origin.x + width, y: origin.y };
          const calibrated = calibrateScaleFromReference(origin, edgeEnd, knownLength, unit);
          expect(calibrated.unit).toBe(unit);
          expectRoundoff(calibrated.pixelsPerUnit, millimetersPerUnit[unit] * pixelsPerMm);
          expectRoundoff(scaleToPixelsPerMm(calibrated) ?? Number.NaN, pixelsPerMm);
          for (const { id, kind, points, pixels, power } of shapes) {
            const item: MeasurementItem = { id, kind, points, pageIndex: 0, scale: calibrated };
            const physicalValueInMm = pixels / pixelsPerMm ** power;
            expectRoundoff(
              computeMeasurementValue(item) * millimetersPerUnit[unit] ** power,
              physicalValueInMm,
            );
            for (const referenceUnit of physicalUnits) {
              const reference = scaleFor(referenceUnit, pixelsPerMm);
              const comparison = compareMeasurementToReferenceScale(item, reference);
              expect(comparison).toMatchObject({
                itemId: id,
                status: "match",
                reason: "none",
                originalUnit: displayUnit(item),
                recordScale: calibrated,
                referenceScale: reference,
                unitDiffers: unit !== referenceUnit,
              });
              expectRoundoff(comparison.relativeDifference ?? Number.NaN, 0);
              expectRoundoff(
                comparison.originalValue * millimetersPerUnit[unit] ** power,
                physicalValueInMm,
              );
            }
          }
        }
      }),
      TEST_FILE,
      equivalent,
    );
  });

  const scaleDifferences = "different physical calibrations compare in the measurement dimension";
  it(scaleDifferences, () => {
    assertMeasurementProperty(
      fc.property(
        rectangle,
        positive,
        fc.constantFrom(...physicalUnits),
        fc.constantFrom(...physicalUnits),
        fc.integer({ min: 5, max: 16 }).map((value) => value / 4),
        ({ origin, width, height }, pixelsPerMm, unit, referenceUnit, factor) => {
          const reference = scaleFor(referenceUnit, pixelsPerMm * factor);
          for (const { id, kind, points, power } of referenceShapes(origin, width, height)) {
            const item: MeasurementItem = {
              id,
              kind,
              points,
              pageIndex: 0,
              scale: scaleFor(unit, pixelsPerMm),
            };
            const comparison = compareMeasurementToReferenceScale(item, reference);
            expect(comparison).toMatchObject({ status: "mismatch", reason: "scale-differs" });
            expectRoundoff(comparison.relativeDifference ?? Number.NaN, 1 - (1 / factor) ** power);
          }
        },
      ),
      TEST_FILE,
      scaleDifferences,
    );
  });

  const incompatible = "pixels are incompatible with every physical unit in either direction";
  it(incompatible, () => {
    assertMeasurementProperty(
      fc.property(rectangle, positive, ({ origin, width, height }, pixelsPerUnit) => {
        const pixels: MeasurementScale = { pixelsPerUnit, unit: "px" };
        expect(scaleToPixelsPerMm(pixels)).toBeNull();
        for (const unit of physicalUnits) {
          const physical = { pixelsPerUnit, unit };
          for (const { id, kind, points } of referenceShapes(origin, width, height)) {
            const base = { id, kind, points, pageIndex: 0 };
            for (const [recordScale, reference] of [
              [pixels, physical],
              [physical, pixels],
            ] as const) {
              expect(
                compareMeasurementToReferenceScale({ ...base, scale: recordScale }, reference),
              ).toMatchObject({
                status: "mismatch",
                reason: "incompatible-unit",
                relativeDifference: null,
              });
            }
            expect(
              compareMeasurementToReferenceScale({ ...base, scale: pixels }, pixels),
            ).toMatchObject({
              status: "match",
              originalUnit: kind === "area" ? "px²" : "px",
              relativeDifference: 0,
            });
          }
        }
      }),
      TEST_FILE,
      incompatible,
    );
  });

  const ordering = "array and Set selections keep the original document order";
  it(ordering, () => {
    assertMeasurementProperty(
      fc.property(selectedDocuments, ({ items, ids }) => {
        const expected = summarize(items.filter(({ id }) => ids.includes(id)));
        const reversed = ids.toReversed();
        for (const selection of [ids, reversed, new Set(ids), new Set(reversed)]) {
          expect(buildMeasurementShareSummary(items, selection)).toStrictEqual(expected);
          expect(JSON.parse(exportMeasurementsShareSummaryJson(items, selection))).toStrictEqual(
            expected,
          );
        }
      }),
      TEST_FILE,
      ordering,
    );
  });

  const allAndEmpty = "omitted, explicit all, and empty selections have their own meaning";
  it(allAndEmpty, () => {
    assertMeasurementProperty(
      fc.property(documents, (items) => {
        const reversed = items.map(({ id }) => id).reverse();
        const expected = summarize(items);
        for (const selection of [undefined, reversed, new Set(reversed)]) {
          expect(buildMeasurementShareSummary(items, selection)).toStrictEqual(expected);
          expect(JSON.parse(exportMeasurementsShareSummaryJson(items, selection))).toStrictEqual(
            expected,
          );
        }
        for (const selection of [[], new Set<string>()]) {
          const empty = { version: 1, items: [] };
          expect(buildMeasurementShareSummary(items, selection)).toStrictEqual(empty);
          expect(JSON.parse(exportMeasurementsShareSummaryJson(items, selection))).toStrictEqual(
            empty,
          );
        }
      }),
      TEST_FILE,
      allAndEmpty,
    );
  });
});
