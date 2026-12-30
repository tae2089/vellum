import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import {
  calibrateScaleFromReference,
  exportMeasurementsJson,
  exportMeasurementsXfdf,
  formatMeasurement,
  importMeasurementsJson,
  type MeasurementItem,
  measureDistance,
  measurePerimeter,
  measurePolygonArea,
} from "../src/measurement.js";

describe("measurement", () => {
  const scale = { pixelsPerUnit: 10, unit: "mm" as const };

  it("computes distance, perimeter, polygon area, and reference scale calibration", () => {
    expect(measureDistance({ x: 0, y: 0 }, { x: 30, y: 40 }, scale)).toBeCloseTo(5);

    const rect = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 0, y: 50 },
    ];
    expect(measurePerimeter(rect, scale, true)).toBeCloseTo(30);
    expect(measurePolygonArea(rect, scale)).toBeCloseTo(50);

    const calibrated = calibrateScaleFromReference({ x: 0, y: 0 }, { x: 200, y: 0 }, 2, "m");
    expect(calibrated).toEqual({ pixelsPerUnit: 100, unit: "m" });
  });

  it.each([
    ["coincident points", { x: 0, y: 0 }, 10],
    ["zero real length", { x: 100, y: 0 }, 0],
    ["negative real length", { x: 100, y: 0 }, -2],
    ["NaN real length", { x: 100, y: 0 }, Number.NaN],
    ["infinite real length", { x: 100, y: 0 }, Number.POSITIVE_INFINITY],
    ["NaN x coordinate", { x: Number.NaN, y: 100 }, 10],
    ["infinite y coordinate", { x: 100, y: Number.NEGATIVE_INFINITY }, 10],
    ["overflowing pixel length", { x: Number.MAX_VALUE, y: Number.MAX_VALUE }, 10],
    ["overflowing scale", { x: 100, y: 0 }, Number.MIN_VALUE],
    ["underflowing scale", { x: Number.MIN_VALUE, y: 0 }, Number.MAX_VALUE],
  ] as const)("rejects invalid calibration with %s (#4169)", (_scenario, point, realLength) => {
    const calibrate = () => calibrateScaleFromReference({ x: 0, y: 0 }, point, realLength, "cm");
    expect(calibrate).toThrow(VellumError);
    expect(calibrate).toThrow(expect.objectContaining({ code: "INVALID_MEASUREMENT_CALIBRATION" }));
  });

  it("allows a genuine one-pixel-per-unit calibration (#4169)", () => {
    expect(calibrateScaleFromReference({ x: -3, y: -4 }, { x: 0, y: 0 }, 5, "cm")).toEqual({
      pixelsPerUnit: 1,
      unit: "cm",
    });
  });

  it("formats values and round-trips JSON + XFDF serialization", () => {
    const items: MeasurementItem[] = [
      {
        id: "m-1",
        pageIndex: 0,
        kind: "area",
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
        scale,
      },
    ];

    expect(formatMeasurement(items[0])).toBe("100.00 mm²");
    const roundtripped = importMeasurementsJson(exportMeasurementsJson(items));
    expect(roundtripped).toEqual(items);

    const xfdf = exportMeasurementsXfdf(items);
    expect(xfdf).toContain('subject="measurement:area"');
    expect(xfdf).toContain('unit="mm"');
    expect(xfdf).toContain("100.00 mm²");
  });

  it("filters out invalid JSON items missing scale so formatMeasurement never throws (#240)", () => {
    const json = JSON.stringify({
      version: 1,
      measurements: [
        {
          id: "bad-no-scale",
          kind: "distance",
          pageIndex: 0,
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
        {
          id: "bad-zero-scale",
          kind: "distance",
          pageIndex: 0,
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
          scale: { pixelsPerUnit: 0, unit: "mm" },
        },
        {
          id: "good",
          kind: "distance",
          pageIndex: 0,
          points: [
            { x: 0, y: 0 },
            { x: 30, y: 40 },
          ],
          scale,
        },
      ],
    });
    const imported = importMeasurementsJson(json);
    expect(imported).toHaveLength(1);
    const [first] = imported;
    expect(first?.id).toBe("good");
    expect(first ? formatMeasurement(first) : "").toBe("5.00 mm");
  });

  it("rejects non-string labels and invalid point counts per measurement kind (#545)", () => {
    const json = JSON.stringify({
      version: 1,
      measurements: [
        {
          id: "num-label",
          pageIndex: 0,
          kind: "distance",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
          label: 23,
        },
        {
          id: "dist-0",
          pageIndex: 0,
          kind: "distance",
          points: [],
          scale: { pixelsPerUnit: 1, unit: "mm" },
        },
        {
          id: "dist-3",
          pageIndex: 0,
          kind: "distance",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
            { x: 3, y: 10 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
        },
        {
          id: "area-2",
          pageIndex: 0,
          kind: "area",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
        },
        {
          id: "valid-dist",
          pageIndex: 0,
          kind: "distance",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
          label: "Line A",
        },
      ],
    });
    const imported = importMeasurementsJson(json);
    expect(imported).toHaveLength(1);
    expect(imported[0]?.id).toBe("valid-dist");
    expect(formatMeasurement(imported[0])).toBe("5.00 mm");
    expect(exportMeasurementsXfdf(imported)).toContain('title="Line A"');
  });
});
