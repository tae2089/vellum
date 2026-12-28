import { expect, test } from "vitest";
import { layoutTabbedParagraphLines } from "../../src/adapters/docx/docx-tab-wrap.js";
import type { DocxRunStyle } from "../../src/adapters/docx/docx-types.js";
import { wrapRuns } from "../../src/adapters/docx/docx-wrap.js";

const small: DocxRunStyle = {
  fontFamily: "serif",
  fontSize: 6,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  highlight: null,
  color: "#000000",
};
const standard = { ...small, fontSize: 11 };

test("#2848 regular lines use their largest font instead of a minimum of 11pt", () => {
  const lines = wrapRuns(
    [
      { text: "NORMAL\n", style: standard },
      { text: "small", style: small },
    ],
    100,
  );
  expect(lines.map(({ height }) => height)).toEqual([11 * 1.45, 6 * 1.45]);
});

test("#2848 lines with tabs use the content or leader size", () => {
  const getHeight = (text: string) =>
    layoutTabbedParagraphLines(
      [{ text, style: small }],
      [{ posPt: 28, align: "left", leader: "dot" }],
      0,
      0,
      100,
      100,
    )?.[0]?.height;
  expect(getHeight("a\tb")).toBeCloseTo(6 * 1.45);
  expect(getHeight("\t")).toBeCloseTo(6 * 1.45);
});
