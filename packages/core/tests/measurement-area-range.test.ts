import { describe, expect, it } from "vitest";
import { type MeasurementItem, measurePolygonArea } from "../src/measurement.js";
import { compareMeasurementToReferenceScale } from "../src/measurement-scale.js";
import { exportMeasurementsShareSummaryJson } from "../src/measurement-share.js";

function triangle(v: number, pixelsPerUnit = v): MeasurementItem {
  return {
    id: "area",
    pageIndex: 0,
    kind: "area",
    points: [
      { x: 0, y: 0 },
      { x: v, y: 0 },
      { x: 0, y: v },
    ],
    scale: { pixelsPerUnit, unit: "mm" },
  };
}

describe("#4271 normalizes measurement factors before quadratic operations", () => {
  it.each([1e-170, 1, 1e170])("preserves area, scale comparison and numeric JSON at %s", (v) => {
    const item = triangle(v);
    expect(measurePolygonArea(item.points, item.scale)).toBe(0.5);
    expect(
      compareMeasurementToReferenceScale(item, { unit: "mm", pixelsPerUnit: 2 * v }),
    ).toMatchObject({ status: "mismatch", relativeDifference: 0.75, originalValue: 0.5 });
    expect(JSON.parse(exportMeasurementsShareSummaryJson([item])).items[0].value).toBe(0.5);
  });

  it("rejects values that cannot be emitted as finite numbers", () => {
    const item = triangle(1e170, 1);
    expect(() => measurePolygonArea(item.points, item.scale)).toThrow(
      expect.objectContaining({ code: "ANNOTATION_FAILED" }),
    );
    expect(() =>
      exportMeasurementsShareSummaryJson([
        {
          ...item,
          kind: "distance",
          points: [
            { x: -Number.MAX_VALUE, y: 0 },
            { x: Number.MAX_VALUE, y: 0 },
          ],
        },
      ]),
    ).toThrow(expect.objectContaining({ code: "ANNOTATION_FAILED" }));
  });
});
