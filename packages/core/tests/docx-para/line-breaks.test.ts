import { expect, test } from "vitest";
import type { DocxRunStyle } from "../../src/adapters/docx/docx-types.js";
import { wrapRuns } from "../../src/adapters/docx/docx-wrap.js";

const style: DocxRunStyle = {
  fontFamily: "serif",
  fontSize: 16,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  highlight: null,
  color: "#000000",
};

test.each([
  ["text\n", 2],
  ["text\n\n\n", 4],
  ["\n", 2],
])("#2843 a paragraph ending in %j has %i lines", (text, count) => {
  const lines = wrapRuns([{ text, style }], 100);
  expect(lines).toHaveLength(count);
  expect(lines.at(-1)).toMatchObject({ runs: [], joinBefore: "\n", width: 0 });
  expect(lines.at(-1)?.height).toBe(lines[0]?.height);
});
