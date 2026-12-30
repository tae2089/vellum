import { describe, expect, it } from "vitest";
import { diffPageTexts, diffRgbaBuffers, diffRgbaBuffersAsync } from "../src/document-diff.js";

describe("document-diff", () => {
  it("computes semantic line-level LCS diff with Korean text", () => {
    const res = diffPageTexts(
      "제목: Vellum\n1항 원본 조항\n공통 문장",
      "제목: Vellum\n1항 수정 조항\n추가된 문장\n공통 문장",
      2,
    );

    expect(res.pageIndex).toBe(2);
    expect(res.unchangedCount).toBe(2);
    expect(res.removedCount).toBe(1);
    expect(res.addedCount).toBe(2);
    expect(res.changeRatio).toBeCloseTo(3 / 5);
    expect(res.ops.some((op) => op.kind === "delete" && op.value === "1항 원본 조항")).toBe(true);
    expect(res.ops.some((op) => op.kind === "insert" && op.value === "추가된 문장")).toBe(true);
  });

  it("computes RGBA visual pixel diff heatmap and respects threshold", () => {
    const before = new Uint8ClampedArray([100, 100, 100, 255, 200, 200, 200, 255]);
    const after = new Uint8ClampedArray([
      105,
      100,
      100,
      255, // delta 5 <= threshold 16 (unchanged)
      250,
      200,
      200,
      255, // delta 50 > threshold 16 (changed)
    ]);

    const res = diffRgbaBuffers(before, after, 2, 1, { threshold: 16 });
    expect(res.totalPixels).toBe(2);
    expect(res.changedPixels).toBe(1);
    expect(res.changeRatio).toBe(0.5);
    // Changed pixel is red
    expect(Array.from(res.heatmap.slice(4, 8))).toEqual([220, 38, 38, 220]);
  });

  it("handles long single-line prepends with bounded memory and compares single vs multi-line consistently (#219)", () => {
    const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
    const longRes = diffPageTexts(words, `NEW ${words}`);
    expect(longRes.addedCount).toBe(2);
    expect(longRes.removedCount).toBe(0);
    expect(longRes.unchangedCount).toBe(599);

    const lineRes = diffPageTexts("alpha beta gamma", "alpha beta gamma\nsecond line");
    expect(lineRes.unchangedCount).toBe(1);
    expect(lineRes.addedCount).toBe(1);
    expect(lineRes.removedCount).toBe(0);
    expect(lineRes.changeRatio).toBe(0.5);
  });
});

describe("visual threshold normalization (#4179)", () => {
  const before = new Uint8Array([0, 0, 0, 255]);
  const after = new Uint8Array([255, 255, 255, 255]);

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "uses the default threshold for nonfinite %s",
    async (threshold) => {
      const expected = diffRgbaBuffers(before, after, 1, 1);
      expect(expected.changedPixels).toBe(1);
      expect(diffRgbaBuffers(before, after, 1, 1, { threshold })).toEqual(expected);
      expect(await diffRgbaBuffersAsync(before, after, 1, 1, { threshold })).toEqual(expected);
      const atDefaultThreshold = new Uint8Array([16, 0, 0, 255]);
      expect(diffRgbaBuffers(before, atDefaultThreshold, 1, 1, { threshold }).changedPixels).toBe(
        0,
      );
    },
  );

  it("keeps thresholds 0, 16 and 255, including equality at the boundary", () => {
    const near = new Uint8Array([16, 0, 0, 255]);
    expect(diffRgbaBuffers(before, near, 1, 1, { threshold: 0 }).changedPixels).toBe(1);
    expect(diffRgbaBuffers(before, near, 1, 1, { threshold: 16 }).changedPixels).toBe(0);
    expect(diffRgbaBuffers(before, after, 1, 1, { threshold: 16 }).changedPixels).toBe(1);
    expect(diffRgbaBuffers(before, after, 1, 1, { threshold: 255 }).changedPixels).toBe(0);
  });
});
