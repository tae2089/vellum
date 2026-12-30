import { describe, expect, it } from "vitest";
import {
  exportMeasurementsJson,
  importMeasurementsJson,
  type MeasurementItem,
} from "../src/measurement.js";
import { normalizeMeasurementIds } from "../src/measurement-identity.js";
import { compareMeasurementsToReferenceScale } from "../src/measurement-scale.js";
import {
  buildMeasurementShareSummary,
  exportMeasurementsShareSummaryJson,
} from "../src/measurement-share.js";

function distance(id: string, pageIndex: number, pixelsPerUnit: number): MeasurementItem {
  return {
    id,
    kind: "distance",
    pageIndex,
    points: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ],
    scale: { pixelsPerUnit, unit: "m" },
    label: `Page ${pageIndex + 1} · ${pixelsPerUnit}`,
    color: "#2563eb",
  };
}

describe("document-wide measurement IDs (#4272)", () => {
  it.each([
    { caseName: "the same page", secondPage: 0 },
    { caseName: "different pages", secondPage: 2 },
  ])("keeps duplicate-ID records distinct on $caseName", ({ secondPage }) => {
    const first = distance("k", 0, 1000);
    const second = distance("k", secondPage, 1);
    const direct = [first, second];
    const imported = importMeasurementsJson(exportMeasurementsJson(direct));
    expect(imported).toEqual([first, { ...second, id: "k~2" }]);
    expect(normalizeMeasurementIds(direct)).toEqual(imported);

    for (const items of [direct, imported]) {
      const firstSummary = { version: 1, items: [{ kind: "distance", value: 0.001, unit: "m" }] };
      const secondSummary = { version: 1, items: [{ kind: "distance", value: 1, unit: "m" }] };
      expect(buildMeasurementShareSummary(items, ["k"])).toEqual(firstSummary);
      expect(buildMeasurementShareSummary(items, new Set(["k~2"]))).toEqual(secondSummary);
      expect(JSON.parse(exportMeasurementsShareSummaryJson(items, ["k~2"]))).toEqual(secondSummary);
      expect(buildMeasurementShareSummary(items).items).toHaveLength(2);

      const report = compareMeasurementsToReferenceScale(items, first.scale);
      expect(report).toMatchObject({ matchCount: 1, mismatchCount: 1 });
      expect(
        report.items.map(({ itemId, status, originalValue }) => ({
          itemId,
          status,
          originalValue,
        })),
      ).toEqual([
        { itemId: "k", status: "match", originalValue: 0.001 },
        { itemId: "k~2", status: "mismatch", originalValue: 1 },
      ]);
    }

    expect(direct.map(({ id }) => id)).toEqual(["k", "k"]);
  });

  it("reserves all supplied IDs and keeps assigned IDs across another round trip", () => {
    const original = ["k", "k", "k~2", "k", "k~3", "k~2"].map((id, page) =>
      distance(id, page, 1000),
    );
    const canonical = normalizeMeasurementIds(original);
    expect(canonical.map(({ id }) => id)).toEqual(["k", "k~4", "k~2", "k~5", "k~3", "k~2~2"]);
    expect(canonical[0]).toBe(original[0]);
    expect(canonical[2]).toBe(original[2]);
    expect(canonical[4]).toBe(original[4]);
    expect(normalizeMeasurementIds(canonical)).toBe(canonical);
    expect(importMeasurementsJson(exportMeasurementsJson(canonical))).toEqual(canonical);
  });

  it("returns an already unique array directly", () => {
    const items = [distance("a", 1, 10), distance("b", 0, 1000)];
    expect(normalizeMeasurementIds(items)).toBe(items);
  });
});
