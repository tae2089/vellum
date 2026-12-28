import { expect, test } from "vitest";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";
import { wrapRuns } from "../../src/adapters/docx/docx-wrap.js";

const base = { ...DEFAULT_RUN_STYLE, fontSize: 20 };

test("#2490 combined run is wrapped as an indivisible span with a narrower width", () => {
  const text = "한글 두 줄 모양";
  const reference = wrapRuns([{ text, style: base }], 400)[0]?.width ?? 0;
  const [line] = wrapRuns(
    [{ text, style: { ...base, eastAsianLayout: { combine: true, brackets: "round" } } }],
    400,
  );
  expect(line?.runs.map((run) => run.text)).toEqual([text]);
  expect(line?.width).toBeLessThan(reference * 0.8);
});

test("#2490 upright text has the width of one column and reserves height", () => {
  const [line] = wrapRuns(
    [{ text: "세워쓰기", style: { ...base, eastAsianLayout: { vert: true } } }],
    400,
  );
  expect(line?.runs[0]?.text).toBe("세워쓰기");
  expect(line?.width).toBeLessThanOrEqual(20);
  expect(line?.height).toBeGreaterThan(70);
});

test("#3370 compresses an upright column into a normal line without changing its width or text", () => {
  const text = "세워쓰기";
  const layout = (vertCompress = false) =>
    wrapRuns([{ text, style: { ...base, eastAsianLayout: { vert: true, vertCompress } } }], 400)[0];
  expect(layout(true)?.width).toBeCloseTo(layout(false)?.width ?? 0);
  expect(layout(true)?.height).toBeCloseTo(20 * 1.45);
  expect(layout(true)?.runs[0]?.text).toBe(text);
});
