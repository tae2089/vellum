// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  diffRgbaBuffersWithFallback,
  diffTextLinesWithFallback,
} from "../src/adapters/binary-wasm-helpers.js";
import {
  diffPageTexts,
  diffRgbaBuffers,
  diffRgbaBuffersAsync,
  MAX_DIFF_PIXELS,
  MAX_DIFF_TOKENS,
} from "../src/document-diff.js";
import {
  assertDiffPixelLimit,
  assertDiffTokenLimit,
  countDiffLines,
} from "../src/document-diff-limits.js";
import { VellumError } from "../src/errors.js";
import {
  type BinaryWasmExports,
  diffRgbaWithWasm,
  diffTextLinesWithWasm,
  runBinaryWithWasmFallback,
  setBinaryWasmModule,
} from "../src/worker/binary-wasm-bridge.js";
import {
  type BinaryWasmExtraExports,
  diffRgbaHeatmapWithWasm,
} from "../src/worker/binary-wasm-extra.js";

function createMinimalMockWasm() {
  const heap = new Uint8Array(2 * 1024 * 1024);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let cursor = 16;

  const malloc = (size: number): number => {
    const ptr = Math.ceil(cursor / 8) * 8;
    cursor = ptr + Math.max(1, size);
    return ptr;
  };
  const writeJson = (value: unknown): number => {
    const encoded = enc.encode(`${JSON.stringify(value)}\0`);
    const ptr = malloc(encoded.byteLength);
    heap.set(encoded, ptr);
    return ptr;
  };

  const textSpy = vi.fn((_before: number, _after: number) =>
    writeJson({
      ops: [{ kind: "equal", value: "line" }],
      addedCount: 0,
      removedCount: 0,
      unchangedCount: 1,
      changeRatio: 0,
    }),
  );
  const heatmapSpy = vi.fn(
    (
      _b: number,
      _a: number,
      len: number,
      _w: number,
      _h: number,
      _t: number,
      changedPtr: number,
      lenPtr: number,
    ) => {
      const outPtr = malloc(len);
      const dv = new DataView(heap.buffer);
      dv.setUint32(changedPtr, 0, true);
      dv.setUint32(lenPtr, len, true);
      return outPtr;
    },
  );
  const rgbaJsonSpy = vi.fn(() =>
    writeJson({ width: 1, height: 1, changedPixels: 0, totalPixels: 1, changeRatio: 0 }),
  );

  const mod: BinaryWasmExtraExports = {
    HEAPU8: heap,
    _malloc: malloc,
    _free: () => {},
    UTF8ToString: (ptr: number) => {
      let end = ptr;
      while (end < heap.length && heap[end] !== 0) end += 1;
      return dec.decode(heap.subarray(ptr, end));
    },
    _vellum_rs_free_string: () => {},
    _vellum_rs_free_bytes: () => {},
    _vellum_rs_diff_text_lines_json: textSpy,
    _vellum_rs_diff_rgba_heatmap: heatmapSpy,
    _vellum_rs_diff_rgba_json: rgbaJsonSpy,
  };

  return { mod, textSpy, heatmapSpy, rgbaJsonSpy };
}

afterEach(() => {
  setBinaryWasmModule(null);
});

describe("Phase 103-3 unified WASM/TS document diff limits (#1405)", () => {
  it("exports the exact same pixel and token caps as Rust binary_diff.rs", () => {
    expect(MAX_DIFF_PIXELS).toBe(32_000_000);
    expect(MAX_DIFF_TOKENS).toBe(20_000);
  });

  it("counts lines with Rust str::lines() semantics (CRLF and trailing newline)", () => {
    expect(countDiffLines("")).toBe(0);
    expect(countDiffLines("a")).toBe(1);
    expect(countDiffLines("a\nb\n")).toBe(2);
    expect(countDiffLines("a\r\nb\r\n")).toBe(2);
    expect(countDiffLines("a\n\nb")).toBe(3);
    expect(countDiffLines("a\n".repeat(MAX_DIFF_TOKENS))).toBe(MAX_DIFF_TOKENS);
    expect(countDiffLines("a\n".repeat(MAX_DIFF_TOKENS + 1))).toBe(MAX_DIFF_TOKENS + 1);
  });

  it("treats CR, CRLF, and LF as equivalent line breaks and preserves actual edits", () => {
    for (const separator of ["\r", "\r\n", "\n"]) {
      expect(countDiffLines(`a${separator}b${separator}`)).toBe(2);
      expect(diffPageTexts(`a${separator}b`, "a\nb")).toMatchObject({
        unit: "line",
        unchangedCount: 2,
        changeRatio: 0,
      });
      expect(diffPageTexts(`a${separator}b`, `a${separator}c`).ops).toEqual([
        { kind: "equal", value: "a" },
        { kind: "delete", value: "b" },
        { kind: "insert", value: "c" },
      ]);
    }

    const overLimit = "a\r".repeat(MAX_DIFF_TOKENS + 1);
    expect(() => diffPageTexts(overLimit, "a\rb")).toThrow(
      expect.objectContaining({
        code: "OFFICE_FALLBACK_LIMIT",
        details: { kind: "tokens", limit: MAX_DIFF_TOKENS, actual: MAX_DIFF_TOKENS + 1 },
      }),
    );
  });

  it("normalizes the strings sent across the WASM diff boundary", () => {
    const { mod, textSpy } = createMinimalMockWasm();
    diffTextLinesWithWasm("a\rb", "a\r\nb", mod);
    const [before, after] = textSpy.mock.calls[0] ?? [];
    expect(mod.UTF8ToString?.(before ?? 0)).toBe("a\nb");
    expect(mod.UTF8ToString?.(after ?? 0)).toBe("a\nb");
  });

  it("enforces pixel limit identically just below, at, and above MAX_DIFF_PIXELS", () => {
    // Boundary checks on shared guard
    expect(assertDiffPixelLimit(8000, 4000)).toBe(MAX_DIFF_PIXELS);
    expect(assertDiffPixelLimit(8000, 3999)).toBe(31_992_000);
    expect(() => assertDiffPixelLimit(32_000_001, 1)).toThrow(
      expect.objectContaining({
        name: "VellumError",
        code: "OFFICE_FALLBACK_LIMIT",
        details: { kind: "pixels", limit: MAX_DIFF_PIXELS, actual: MAX_DIFF_PIXELS + 1 },
      }),
    );
    expect(() => assertDiffPixelLimit(1_000_000, 1_000_000)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(() => assertDiffPixelLimit(Number.MAX_SAFE_INTEGER, 2)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
  });

  it("rejects over-limit pixel diffs with VellumError on TS path without calling fallback", async () => {
    setBinaryWasmModule(null);
    const tiny = new Uint8Array(4);
    const tsFallback = vi.fn(() => {
      throw new Error("tsFallback must not run on pixel limit exceeded");
    });

    expect(() => diffRgbaBuffers(tiny, tiny, 32_000_001, 1)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    await expect(diffRgbaBuffersAsync(tiny, tiny, 32_000_001, 1)).rejects.toMatchObject({
      code: "OFFICE_FALLBACK_LIMIT",
    });
    expect(() => diffRgbaBuffersWithFallback(tiny, tiny, 32_000_001, 1, 16, tsFallback)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(tsFallback).not.toHaveBeenCalled();
  });

  it("rejects over-limit pixel diffs with VellumError on WASM path without calling FFI or fallback", () => {
    const { mod, heatmapSpy, rgbaJsonSpy } = createMinimalMockWasm();
    setBinaryWasmModule(mod as BinaryWasmExports);
    const tiny = new Uint8Array(4);
    const tsFallback = vi.fn(() => {
      throw new Error("tsFallback must not run on pixel limit exceeded");
    });

    expect(() => diffRgbaBuffers(tiny, tiny, 8000, 4001)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(() => diffRgbaBuffersWithFallback(tiny, tiny, 8000, 4001, 16, tsFallback)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(() => diffRgbaHeatmapWithWasm(tiny, tiny, 8000, 4001, 16, mod)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(() => diffRgbaWithWasm(tiny, tiny, 8000, 4001, 16, mod)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(heatmapSpy).not.toHaveBeenCalled();
    expect(rgbaJsonSpy).not.toHaveBeenCalled();
    expect(tsFallback).not.toHaveBeenCalled();
  });

  it("matches Rust line splitting for final terminators and blank lines in the TS fallback", () => {
    setBinaryWasmModule(null);
    for (const after of ["A\n", "A\r\n"]) {
      expect(diffPageTexts("A", after)).toMatchObject({
        unit: "line",
        ops: [{ kind: "equal", value: "A" }],
        changeRatio: 0,
      });
    }
    expect(diffPageTexts("A\n", "A\n\n")).toMatchObject({
      ops: [
        { kind: "equal", value: "A" },
        { kind: "insert", value: "" },
      ],
      changeRatio: 0.5,
    });
    expect(diffPageTexts("A\r\nB", "A\r\n\r\nB").ops).toEqual([
      { kind: "equal", value: "A" },
      { kind: "insert", value: "" },
      { kind: "equal", value: "B" },
    ]);
    expect(diffPageTexts("", "\n").ops).toEqual([{ kind: "insert", value: "" }]);
    expect(diffPageTexts("A\r", "A\r\r\n").ops).toEqual([
      { kind: "equal", value: "A" },
      { kind: "insert", value: "" },
    ]);
  });

  it("enforces MAX_DIFF_TOKENS just at/below and above limit on TS path (line and word modes)", () => {
    setBinaryWasmModule(null);
    const underLines = "line\n".repeat(MAX_DIFF_TOKENS - 1);
    const atLines = "line\n".repeat(MAX_DIFF_TOKENS);
    const overLines = "line\n".repeat(MAX_DIFF_TOKENS + 1);
    const overNoTrailing = `${"line\n".repeat(MAX_DIFF_TOKENS)}last`;

    expect(() => assertDiffTokenLimit(MAX_DIFF_TOKENS, MAX_DIFF_TOKENS)).not.toThrow();
    expect(() => assertDiffTokenLimit(MAX_DIFF_TOKENS + 1, 0)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );

    expect(diffPageTexts(underLines, underLines).unit).toBe("line");
    expect(diffPageTexts(atLines, atLines.slice(0, -1))).toMatchObject({
      unit: "line",
      unchangedCount: MAX_DIFF_TOKENS,
      changeRatio: 0,
    });
    expect(() => diffPageTexts(overLines, "a\nb")).toThrow(
      expect.objectContaining({
        code: "OFFICE_FALLBACK_LIMIT",
        details: { kind: "tokens", limit: MAX_DIFF_TOKENS, actual: MAX_DIFF_TOKENS + 1 },
      }),
    );
    expect(() => diffPageTexts("a\nb", overNoTrailing)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );

    const tsFallback = vi.fn(() => {
      throw new Error("tsFallback must not run on token limit exceeded");
    });
    expect(() => diffTextLinesWithFallback(overLines, "a\nb", 0, tsFallback)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(tsFallback).not.toHaveBeenCalled();

    // Word mode: 10,000 words + 9,999 whitespace tokens = 19,999 <= 20,000 passes; 10,001 words = 20,001 throws
    const underWords = Array.from({ length: 10_000 }, (_, i) => `w${i}`).join(" ");
    const overWords = Array.from({ length: 10_001 }, (_, i) => `w${i}`).join(" ");
    expect(diffPageTexts(underWords, underWords).unit).toBe("word");
    expect(() => diffPageTexts(overWords, overWords)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
  });

  it("enforces MAX_DIFF_TOKENS just at/below and above limit on WASM path without fallback", () => {
    const { mod, textSpy } = createMinimalMockWasm();
    setBinaryWasmModule(mod as BinaryWasmExports);
    const atLines = "line\n".repeat(MAX_DIFF_TOKENS);
    const overLines = "line\n".repeat(MAX_DIFF_TOKENS + 1);
    const tsFallback = vi.fn(() => {
      throw new Error("tsFallback must not run on token limit exceeded");
    });

    // At limit -> routes to WASM successfully
    expect(diffPageTexts(atLines, atLines, 3).pageIndex).toBe(3);
    expect(textSpy).toHaveBeenCalledTimes(1);

    textSpy.mockClear();
    // Over limit -> throws immediately without calling WASM FFI or TS fallback
    expect(() => diffPageTexts(overLines, atLines, 3)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(() => diffTextLinesWithFallback(overLines, atLines, 3, tsFallback)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(() => diffTextLinesWithWasm(overLines, atLines, mod)).toThrow(
      expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }),
    );
    expect(textSpy).not.toHaveBeenCalled();
    expect(tsFallback).not.toHaveBeenCalled();
  });

  it("distinguishes OFFICE_FALLBACK_LIMIT from WASM unavailability and OOM errors", () => {
    const { mod } = createMinimalMockWasm();
    const fallback = vi.fn(() => "ts-result");

    // 1. WASM unavailable (null module) -> fallback runs
    expect(runBinaryWithWasmFallback(40_000, () => "wasm", fallback, { module: null })).toEqual({
      source: "ts-fallback",
      data: "ts-result",
    });
    expect(fallback).toHaveBeenCalledTimes(1);

    // 2. WASM returns null (unsupported / runtime failure) -> fallback runs
    fallback.mockClear();
    expect(runBinaryWithWasmFallback(40_000, () => null, fallback, { module: mod })).toEqual({
      source: "ts-fallback",
      data: "ts-result",
      error: "WASM binary op returned null",
    });
    expect(fallback).toHaveBeenCalledTimes(1);

    // 3. WASM throws allocation error (RENDER_FAILED) -> fallback runs
    fallback.mockClear();
    expect(
      runBinaryWithWasmFallback(
        40_000,
        () => {
          throw new VellumError("RENDER_FAILED", "OOM");
        },
        fallback,
        { module: mod },
      ),
    ).toEqual({ source: "ts-fallback", data: "ts-result", error: "OOM" });
    expect(fallback).toHaveBeenCalledTimes(1);

    // 4. WASM throws limit error (OFFICE_FALLBACK_LIMIT) -> rethrows immediately, NO fallback
    fallback.mockClear();
    expect(() =>
      runBinaryWithWasmFallback(
        40_000,
        () => {
          throw new VellumError("OFFICE_FALLBACK_LIMIT", "Limit exceeded");
        },
        fallback,
        { module: mod },
      ),
    ).toThrow(expect.objectContaining({ code: "OFFICE_FALLBACK_LIMIT" }));
    expect(fallback).not.toHaveBeenCalled();
  });
});
