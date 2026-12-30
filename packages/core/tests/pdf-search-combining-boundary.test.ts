import { beforeAll, describe, expect, it } from "vitest";
import { findCrossLineRanges } from "../src/worker/pdfium-search-collapse.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import {
  createSearchIndex,
  destroySearchIndex,
  querySearchIndex,
  setSearchIndexPage,
} from "../src/worker/search-index-bridge.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

const marks = [
  { name: "nonspacing mark", value: "\u0301" },
  { name: "supplementary spacing mark", value: "\u{1d165}" },
  { name: "class-zero spacing mark", value: "\u0f3e" },
  { name: "enclosing mark", value: "\u20dd" },
];
let core: VellumCoreModule;

beforeAll(async () => {
  core = (await loadRealVellumCoreWasm()) as unknown as VellumCoreModule;
});

describe("PDF whole-word search with combining marks (#4249)", () => {
  it.each(marks)("keeps the $name attached in cross-line matches", ({ value }) => {
    const raw = `😀 (foo\r\nbar${value})`;
    expect(findCrossLineRanges(raw, /foo bar/gu, true, true)).toEqual([]);
    expect(findCrossLineRanges(raw, /foo bar/gu, true, false)).toEqual([{ start: 4, length: 8 }]);
    expect(findCrossLineRanges(raw, new RegExp(`foo bar${value}`, "gu"), true, true)).toEqual([
      { start: 4, length: 8 + value.length },
    ]);
    expect(findCrossLineRanges(`${value}foo\nbar`, /foo bar/gu, true, true)).toEqual([]);
  });

  it.each(marks)("keeps the $name attached in the actual WASM Rust index", ({ value }) => {
    const handle = createSearchIndex(core);
    expect(handle).toBeGreaterThan(0);
    try {
      expect(setSearchIndexPage(core, handle, 0, `😀 (cafe${value})`)).toBe(true);
      expect(querySearchIndex(core, handle, "cafe", { wholeWord: true })).toEqual([]);
      expect(querySearchIndex(core, handle, "cafe")).toMatchObject([
        { pageIndex: 0, startChar: 4, charLen: 4 },
      ]);
      expect(querySearchIndex(core, handle, `cafe${value}`, { wholeWord: true })).toMatchObject([
        { pageIndex: 0, startChar: 4, charLen: 4 + value.length },
      ]);
    } finally {
      destroySearchIndex(core, handle);
    }
  });
  it.each([
    { name: "LF", separator: "\n", hyphenBreak: "\r\n" },
    { name: "U+2028", separator: "\u2028", hyphenBreak: "\u2028" },
  ])(
    "checks a supplementary mark beyond a hyphen join across $name",
    ({ separator, hyphenBreak }) => {
      const mark = "\u{1d165}";
      const left = `${mark}\u00adfoo${separator}bar`;
      const right = `foo${separator}bar-${hyphenBreak}${mark}`;
      const handle = createSearchIndex(core);
      expect(handle).toBeGreaterThan(0);
      try {
        expect(setSearchIndexPage(core, handle, 0, left)).toBe(true);
        expect(setSearchIndexPage(core, handle, 1, right)).toBe(true);
        for (const [raw, start] of [
          [left, 3],
          [right, 0],
        ] as const) {
          expect(findCrossLineRanges(raw, /foo bar/gu, true, true)).toEqual([]);
          expect(findCrossLineRanges(raw, /foo bar/gu, true, false)).toEqual([
            { start, length: 7 },
          ]);
        }
        expect(querySearchIndex(core, handle, "foo bar", { wholeWord: true })).toEqual([]);
        const complete = `foo bar${mark}`;
        expect(findCrossLineRanges(right, new RegExp(complete, "gu"), true, true)).toEqual([
          { start: 0, length: right.length },
        ]);
        expect(querySearchIndex(core, handle, complete, { wholeWord: true })).toMatchObject([
          { pageIndex: 1, startChar: 0, charLen: right.length },
        ]);
      } finally {
        destroySearchIndex(core, handle);
      }
    },
  );

  it("folds sigma across a line separator while preserving the surrounding mark boundary", () => {
    const mark = "\u{1d165}";
    const raw = `😀 Ο\u2028Σ${mark}`;
    const partial = { pageIndex: 0, startChar: 3, charLen: 3 };
    const complete = { pageIndex: 0, startChar: 3, charLen: 5 };
    const handle = createSearchIndex(core);
    expect(handle).toBeGreaterThan(0);
    try {
      expect(setSearchIndexPage(core, handle, 0, raw)).toBe(true);
      expect(querySearchIndex(core, handle, "ος")).toMatchObject([partial]);
      expect(querySearchIndex(core, handle, "ος", { wholeWord: true })).toEqual([]);
      expect(querySearchIndex(core, handle, `ος${mark}`, { wholeWord: true })).toMatchObject([
        complete,
      ]);
      expect(findCrossLineRanges(raw, /ος/giu, true, true)).toEqual([]);
      expect(findCrossLineRanges(raw, new RegExp(`ος${mark}`, "giu"), true, true)).toEqual([
        { start: complete.startChar, length: complete.charLen },
      ]);
    } finally {
      destroySearchIndex(core, handle);
    }
  });
});
