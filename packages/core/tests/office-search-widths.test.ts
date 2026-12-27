import { expect, it } from "vitest";
import { findPageTextMatches } from "../src/adapters/office-search.js";
import { registerSearchWidths, runOffsets } from "../src/adapters/office-search-widths.js";
import { alignSpansToFullText, parseRhwpTextLayout } from "../src/worker/hwp-runtime.js";

it("uses measured UTF-16 boundaries and only measures once across partial matches", () => {
  const text = "i😀한i";
  const rect = { left: 0, top: 0, width: 1, height: 1 };
  const spans = [{ text, rect, charStart: 0, charEnd: text.length, fontSize: 12 }];
  let calls = 0;
  registerSearchWidths(rect, () => {
    calls++;
    return runOffsets(text, (ch) => (ch === "i" ? 1 : 4));
  });
  expect(findPageTextMatches(0, text, spans, /i😀한i/gu)[0]?.rects).toEqual([rect]);
  expect(calls).toBe(0);
  const matches = findPageTextMatches(0, text, spans, /😀|한/gu);
  expect(matches[0]?.rects[0]?.left).toBeCloseTo(0.1);
  expect(matches[1]?.rects[0]?.left).toBeCloseTo(0.5);
  expect(matches[1]?.rects[0]?.width).toBeCloseTo(0.4);
  expect(calls).toBe(1);
});

it("preserves native RHWP advances across logical text alignment", () => {
  const text = "한글 ";
  const raw = parseRhwpTextLayout(
    JSON.stringify({ runs: [{ text, x: 10, y: 20, w: 25, h: 10, charX: [0, 10, 20, 25] }] }),
    100,
    100,
  );
  const full = "A 한글 ";
  const spans = alignSpansToFullText(raw, full);
  const hit = findPageTextMatches(0, full, spans, /글/gu)[0]?.rects[0];
  expect(hit?.left).toBeCloseTo(0.2);
  expect(hit?.width).toBeCloseTo(0.1);
});
