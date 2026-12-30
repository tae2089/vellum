import { describe, expect, it } from "vitest";
import { findAreaLabelPlacement } from "../src/components/measurement-area-label.js";

const view = { width: 240, height: 240 };

describe("area label placement", () => {
  it("is unchanged by subdividing a slanted edge, reversing or explicitly closing a ring", () => {
    const a = { x: 30, y: 50 };
    const b = { x: 130, y: 70 };
    const c = { x: 110, y: 170 };
    const d = { x: 10, y: 150 };
    const glyph = { width: 40, height: 16 };
    const base = findAreaLabelPlacement([a, b, c, d], glyph, view);
    expect(base).toEqual({ center: { x: 70, y: 110 } });
    expect(findAreaLabelPlacement([c, b, { x: 80, y: 60 }, a, d, c], glyph, view)).toEqual(base);
  });

  it("keeps the full glyph box clear of an indentation entering from below", () => {
    const points = [
      { x: 20, y: 20 },
      { x: 140, y: 20 },
      { x: 140, y: 100 },
      { x: 85, y: 100 },
      { x: 85, y: 50 },
      { x: 75, y: 50 },
      { x: 75, y: 100 },
      { x: 20, y: 100 },
    ];
    expect(findAreaLabelPlacement(points, { width: 80, height: 24 }, view)).toEqual({
      center: { x: 80, y: 35 },
    });
  });

  it("keeps a narrow polygon's callout in the viewport and its leader inside the polygon", () => {
    const points = [
      { x: 0, y: 4 },
      { x: 60, y: 4 },
      { x: 60, y: 8 },
      { x: 0, y: 8 },
    ];
    expect(findAreaLabelPlacement(points, { width: 100, height: 20 }, view)).toEqual({
      center: { x: 50, y: 28 },
      leaderFrom: { x: 30, y: 6 },
    });
  });
});
