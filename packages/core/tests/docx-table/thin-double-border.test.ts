import { describe, expect, it } from "vitest";
import { borderStrokes } from "../../src/adapters/docx/docx-table/border-lines.js";

const offsets = (style: "double" | "single" | "triple", sizePt: number) =>
  borderStrokes({ style, color: "#000000", sizePt }, [0, 0], [10, 0], 1).map((stroke) => ({
    y: stroke.points[0]?.[1] ?? 0,
    width: stroke.width,
  }));

describe("DOCX thin double table borders (#3437)", () => {
  it("leave a clear gap between their two lines", () => {
    for (const size of [0.5, 0.75, 1]) {
      const [first, second] = offsets("double", size);
      const white = Math.abs((second?.y ?? 0) - (first?.y ?? 0)) - (first?.width ?? 0);
      expect(white).toBeGreaterThanOrEqual(1.5);
    }
  });

  it("do not change wide double borders or other styles", () => {
    expect(offsets("double", 6).map((line) => line.y)).toEqual([-2.7, 2.7]);
    expect(offsets("single", 0.5).map((line) => line.y)).toEqual([0]);
    expect(offsets("triple", 0.5).map((line) => line.y)).toEqual([-1.5, 0, 1.5]);
  });
});
