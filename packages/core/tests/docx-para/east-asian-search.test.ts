import { expect, test } from "vitest";
import { createEmptyDocxPage } from "../../src/adapters/docx/docx-layout-extras.js";
import { eastAsianRunSearchRects } from "../../src/adapters/docx/docx-para/east-asian-search.js";
import { positionedRunRect } from "../../src/adapters/docx/docx-para/link-tooltip.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";
import type { TextSpan } from "../../src/types.js";

const pageSize = { width: 500, height: 800 };
const fontSize = 20;
const span = (text: string): TextSpan => ({
  charStart: 0,
  text,
  rect: { left: 0.2, top: 0.3, width: 0.12, height: 0.13 },
});

test("#3369 offsets inside a combining grapheme select its entire vertical glyph and preserve the line origin", () => {
  const style = { ...DEFAULT_RUN_STYLE, fontSize, eastAsianLayout: { vert: true } };
  const search = (start: number, end: number) =>
    eastAsianRunSearchRects(span("e\u0301가끝"), style, pageSize, start, end);
  const first = search(1, 2)[0];
  const next = search(2, 3)[0];
  expect(first?.top).toBeCloseTo(0.3);
  expect((first?.height ?? 0) * pageSize.height).toBeCloseTo(21);
  expect(((next?.top ?? 0) - (first?.top ?? 0)) * pageSize.height).toBeCloseTo(20);
});

test("#3369 ranges crossing combined rows return separate rectangles", () => {
  const style = {
    ...DEFAULT_RUN_STYLE,
    fontSize,
    eastAsianLayout: { combine: true, brackets: "round" },
  };
  const painted = eastAsianRunSearchRects(span("가나다라"), style, pageSize, 1, 3);
  expect(painted).toHaveLength(2);
  expect(painted[1]?.top).toBeGreaterThan(painted[0]?.top ?? 0);
  expect(painted[1]?.left).toBeLessThan(painted[0]?.left ?? 0);
});

test("#3370 compression shrinks search boxes along the vertical axis only", () => {
  const style = {
    ...DEFAULT_RUN_STYLE,
    fontSize,
    eastAsianLayout: { vert: true, vertCompress: true },
  };
  const input = span("가나다라");
  const first = eastAsianRunSearchRects(input, style, pageSize, 0, 1)[0];
  const last = eastAsianRunSearchRects(input, style, pageSize, 3, 4)[0];
  expect(last?.width).toBe(first?.width);
  expect(((last?.top ?? 0) - (first?.top ?? 0)) * pageSize.height).toBeCloseTo(
    (3 * fontSize * 1.45) / 4.25,
  );
});

test("#3369 vertical run uses its own ink geometry even on an oversized line", () => {
  const run = {
    text: "가나다",
    x: 15,
    width: 20,
    style: { ...DEFAULT_RUN_STYLE, fontSize, eastAsianLayout: { vert: true } },
  };
  const page = createEmptyDocxPage(0, pageSize.width, pageSize.height);
  const rect = positionedRunRect(
    page,
    {
      x: 50,
      y: 40,
      width: 100,
      height: 110,
      align: "left",
      runs: [run, { text: "X", x: 50, width: 30, style: { ...DEFAULT_RUN_STYLE, fontSize: 40 } }],
    },
    run,
    0,
  );
  expect(rect.top * page.height).toBeCloseTo(57);
  expect(rect.height * page.height).toBeCloseTo(61);
});
