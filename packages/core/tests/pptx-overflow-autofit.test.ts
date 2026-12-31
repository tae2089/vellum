import { describe, expect, it } from "vitest";
import {
  computeOverflowShrinkScale,
  fitTextScaleToHeight,
} from "../src/adapters/pptx/pptx-text/overflow-autofit.js";

describe("PPTX overflow auto-fit helpers", () => {
  it("returns 1 when content already fits inside the box", () => {
    expect(computeOverflowShrinkScale(80, 100)).toBe(1);
    expect(fitTextScaleToHeight((s) => 80 * s, 100)).toBe(1);
  });

  it("shrinks proportionally and clamps to minScale", () => {
    expect(computeOverflowShrinkScale(125, 100)).toBe(0.8);
    expect(computeOverflowShrinkScale(300, 100, 0.65)).toBe(0.65);
  });

  it("binary-searches the largest fitting scale within [minScale, 1]", () => {
    const scale = fitTextScaleToHeight((s) => 150 * s * s, 100, 0.65);
    expect(scale).toBeGreaterThan(0.8);
    expect(scale).toBeLessThanOrEqual(0.82);
    expect(150 * scale * scale).toBeLessThanOrEqual(100);
  });

  it("returns minScale when even minimum scale overflows", () => {
    expect(fitTextScaleToHeight((s) => 400 * s, 100, 0.65)).toBe(0.65);
  });
});
