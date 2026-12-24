import type { NormalizedRect } from "@vellum/core";
import { describe, expect, it } from "vitest";
import { transformNormalizedRect } from "../src/components/text-layer.js";

describe("transformNormalizedRect", () => {
  const sample: NormalizedRect = { left: 0.1, top: 0.2, width: 0.3, height: 0.1 };

  it("returns an identical copy for 0 degrees", () => {
    const out = transformNormalizedRect(sample, 0);
    expect(out).toEqual(sample);
    expect(out).not.toBe(sample);
  });

  it("rotates coordinates clockwise for 90, 180, and 270 degrees", () => {
    const r90 = transformNormalizedRect(sample, 90);
    expect(r90.left).toBeCloseTo(0.7);
    expect(r90.top).toBeCloseTo(0.1);
    expect(r90.width).toBeCloseTo(0.1);
    expect(r90.height).toBeCloseTo(0.3);

    const r180 = transformNormalizedRect(sample, 180);
    expect(r180.left).toBeCloseTo(0.6);
    expect(r180.top).toBeCloseTo(0.7);
    expect(r180.width).toBeCloseTo(0.3);
    expect(r180.height).toBeCloseTo(0.1);

    const r270 = transformNormalizedRect(sample, 270);
    expect(r270.left).toBeCloseTo(0.2);
    expect(r270.top).toBeCloseTo(0.6);
    expect(r270.width).toBeCloseTo(0.1);
    expect(r270.height).toBeCloseTo(0.3);
  });

  it("returns to original rect after four 90-degree rotations", () => {
    let rect = sample;
    for (let i = 0; i < 4; i++) {
      rect = transformNormalizedRect(rect, 90);
    }
    expect(rect.left).toBeCloseTo(sample.left);
    expect(rect.top).toBeCloseTo(sample.top);
    expect(rect.width).toBeCloseTo(sample.width);
    expect(rect.height).toBeCloseTo(sample.height);
  });
});
