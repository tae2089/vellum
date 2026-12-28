import { expect, test } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import {
  estimateTextWidth,
  getEffectiveFontSize,
  getRunDisplayText,
} from "../../src/adapters/docx/docx-metrics.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

test("#2599 small caps only shrink lowercase graphemes while preserving source text", () => {
  const style = { ...DEFAULT_RUN_STYLE, fontSize: 20, smallCaps: true };
  const text = "한글 abc ABC 123 e\u0301";
  const { lines } = layoutParagraphIntoLines(
    {
      kind: "paragraph",
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      runs: [{ text, style }],
    },
    0,
    0,
    500,
  );
  const runs = lines[0]?.runs ?? [];
  expect(runs.map((run) => run.text).join("")).toBe(text);
  expect(
    runs.map((run) => [getRunDisplayText(run.text, run.style), getEffectiveFontSize(run.style)]),
  ).toEqual([
    ["한글 ", 20],
    ["ABC", 16.4],
    [" ABC 123 ", 20],
    ["E\u0301", 16.4],
  ]);
  expect(estimateTextWidth(text, style)).toBeCloseTo(lines[0]?.width ?? 0);
});

test("#3371 measures only ruby lowercase letters at small size without breaking the annotation group", () => {
  const style = {
    ...DEFAULT_RUN_STYLE,
    fontSize: 24,
    smallCaps: true,
    ruby: { text: "안내", fontSize: 10, raise: 21, color: "#111827", fontFamily: "sans-serif" },
  };
  const text = "abc ABC";
  const { lines } = layoutParagraphIntoLines(
    {
      kind: "paragraph",
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      runs: [{ text, style }],
    },
    0,
    0,
    43,
  );
  expect(lines).toHaveLength(1);
  expect(lines[0]?.runs).toHaveLength(1);
  expect(lines[0]?.runs[0]).toMatchObject({ text, style: { ruby: style.ruby } });
  const { ruby, ...base } = style;
  const width =
    estimateTextWidth("abc", base) + estimateTextWidth(" ABC", { ...base, smallCaps: false });
  expect(lines[0]?.width).toBeCloseTo(width);
});
