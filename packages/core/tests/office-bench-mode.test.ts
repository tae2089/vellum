import { describe, expect, it } from "vitest";
import {
  browserCanvasMode,
  formatOfficeBenchmarkTable,
  mockCanvasMode,
} from "../../../scripts/office-bench-mode.mjs";

describe("Office benchmark Canvas measurements", () => {
  it("uses UTF-16 length and no drawing in the mock, independent of glyph and font size", () => {
    const context = mockCanvasMode.createCanvas().getContext();
    expect(context.measureText("i").width).toBe(7);
    expect(context.measureText("한").width).toBe(7);
    expect(context.measureText("𠀀").width).toBe(14);
    context.font = "32px serif";
    expect(context.measureText("i").width).toBe(7);
    expect(context.fillText("한", 0, 20)).toBeUndefined();
    expect(context.drawImage({}, 0, 0)).toBeUndefined();
  });

  it.each([
    [mockCanvasMode.measurement, browserCanvasMode.measurement],
    [browserCanvasMode.measurement, mockCanvasMode.measurement],
  ])("prints only the selected Canvas timing and its scope", (measurement, other) => {
    const table = formatOfficeBenchmarkTable({
      measurement,
      results: [
        {
          format: "fixture",
          sizeKb: 1,
          pages: 1,
          loadMs: 2,
          [measurement.metric]: 3,
          searchMs: 4,
          searchHits: 1,
        },
      ],
    });
    expect(measurement.metric).not.toBe(other.metric);
    expect(table).toContain(measurement.environment);
    expect(table).toContain(measurement.includes);
    expect(table).toContain(measurement.excludes);
    expect(table).toContain(measurement.column);
    expect(table).not.toContain(other.column);
    expect(table).toContain("| fixture | 1 | 1 | 2 | 3 | 4 | 1 |");
  });
});
