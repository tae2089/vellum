import { describe, expect, it } from "vitest";
import {
  diffPageTexts,
  diffRgbaBuffers,
  MAX_DIFF_TOKENS,
  summarizeTextDiff,
} from "../src/document-diff.js";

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

  it("can isolate a one-character replacement in unspaced text #4181", () => {
    const before = "서울특별시청";
    const after = "서울특별시장";
    expect(diffPageTexts(before, after)).toMatchObject({ unit: "word", changeRatio: 1 });
    const result = diffPageTexts(before, after, 4, { granularity: "grapheme" });
    expect(result).toEqual({
      pageIndex: 4,
      unit: "grapheme",
      ops: [
        ...[..."서울특별시"].map((value) => ({ kind: "equal", value })),
        { kind: "delete", value: "청" },
        { kind: "insert", value: "장" },
      ],
      addedCount: 1,
      removedCount: 1,
      unchangedCount: 5,
      changeRatio: 2 / 7,
    });
    expect(summarizeTextDiff(result)).toMatchObject({ unit: "grapheme", unchangedCount: 5 });
  });

  it("keeps combining sequences, joined emoji and original separators whole #4181", () => {
    const before = "e\u0301\r\n👨‍👩‍👧‍👦";
    const after = "e\u0300\r\n👨‍👩‍👧‍👧";
    const result = diffPageTexts(before, after, 0, { granularity: "grapheme" });
    expect(result.ops).toEqual([
      { kind: "delete", value: "e\u0301" },
      { kind: "insert", value: "e\u0300" },
      { kind: "equal", value: "\r\n" },
      { kind: "delete", value: "👨‍👩‍👧‍👦" },
      { kind: "insert", value: "👨‍👩‍👧‍👧" },
    ]);
    expect(
      result.ops
        .filter(({ kind }) => kind !== "insert")
        .map(({ value }) => value)
        .join(""),
    ).toBe(before);
    expect(
      result.ops
        .filter(({ kind }) => kind !== "delete")
        .map(({ value }) => value)
        .join(""),
    ).toBe(after);
  });

  it("enforces the diff token cap per side in grapheme mode #4181", () => {
    const options = { granularity: "grapheme" } as const;
    const atLimit = "x".repeat(MAX_DIFF_TOKENS);
    expect(diffPageTexts(atLimit, atLimit, 0, options).unchangedCount).toBe(MAX_DIFF_TOKENS);
    const overLimit = `${atLimit}x`;
    for (const [before, after] of [
      [overLimit, ""],
      ["", overLimit],
    ]) {
      expect(() => diffPageTexts(before, after, 0, options)).toThrow(
        expect.objectContaining({
          code: "OFFICE_FALLBACK_LIMIT",
          details: { kind: "tokens", limit: MAX_DIFF_TOKENS, actual: MAX_DIFF_TOKENS + 1 },
        }),
      );
    }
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
