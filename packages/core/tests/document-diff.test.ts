import { describe, expect, it, vi } from "vitest";
import {
  diffPageTexts,
  diffRgbaBuffers,
  diffRgbaBuffersAsync,
  MAX_DIFF_TOKENS,
  summarizeTextDiff,
} from "../src/document-diff.js";
import { VellumError } from "../src/errors.js";
import type { OfficeWorkerRequest } from "../src/worker/office-worker.js";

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

  it.each([
    [0, 0],
    [0, 4],
    [4, 3],
    [3, 3],
    [8, 8],
  ])("rejects incomplete or oversized RGBA data (%i vs %i bytes)", async (left, right) => {
    const before = new Uint8Array(left);
    const after = new Uint8ClampedArray(right);
    const error = expect.objectContaining({
      code: "RENDER_FAILED",
      details: { expected: 4, before: left, after: right },
    });

    expect(() => diffRgbaBuffers(before, after, 1, 1, { threshold: 0 })).toThrow(VellumError);
    expect(() => diffRgbaBuffers(before, after, 1, 1, { threshold: 0 })).toThrow(error);
    await expect(diffRgbaBuffersAsync(before, after, 1, 1, { threshold: 0 })).rejects.toMatchObject(
      error,
    );
  });

  it("accepts exact byte views for identical transparent pixels and zero-area images", () => {
    const before = new Uint8Array(12).subarray(4, 8);
    const after = new Uint8ClampedArray(4);
    expect(diffRgbaBuffers(before, after, 1, 1, { threshold: 0 })).toMatchObject({
      changedPixels: 0,
      changeRatio: 0,
      totalPixels: 1,
    });
    const empty = new Uint8Array();
    expect(diffRgbaBuffers(empty, empty, 0, 1).heatmap).toHaveLength(0);
  });

  it("validates raw diff requests on the Worker before reporting a result", async () => {
    const postMessage = vi.fn();
    const scope = {
      postMessage,
      onmessage: undefined as undefined | ((event: { data: OfficeWorkerRequest }) => Promise<void>),
    };
    vi.stubGlobal("self", scope);
    try {
      await import("../src/worker/office-worker.js");
      const send = scope.onmessage;
      if (!send) throw new Error("Office worker could not initialize");
      const request = {
        kind: "diff-rgba" as const,
        width: 1,
        height: 1,
        options: { threshold: 0 },
      };
      await send({
        data: { ...request, id: 1, before: new ArrayBuffer(3), after: new ArrayBuffer(3) },
      });
      expect(postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 1, ok: false, code: "RENDER_FAILED" }),
      );
      await send({
        data: { ...request, id: 2, before: new ArrayBuffer(4), after: new ArrayBuffer(4) },
      });
      expect(postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: 2,
          ok: true,
          kind: "diff-rgba",
          result: expect.objectContaining({ changedPixels: 0, changeRatio: 0, totalPixels: 1 }),
        }),
        expect.any(Array),
      );
    } finally {
      vi.unstubAllGlobals();
    }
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
