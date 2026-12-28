import { expect, test } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import { estimateTextWidth } from "../../src/adapters/docx/docx-metrics.js";
import type { DocxAlign, DocxParagraph, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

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
const visible = estimateTextWidth("Alpha beta", style);
const wideSpace = { ...style, fontSize: 24 };
const width = visible + 14;

function layout(align: DocxAlign, following: string) {
  const para: DocxParagraph = {
    kind: "paragraph",
    align,
    indentLeft: 0,
    spaceBefore: 0,
    spaceAfter: 0,
    runs: [
      { text: "Alpha beta", style },
      { text: " ", style: wideSpace },
      { text: following, style },
    ],
  };
  return layoutParagraphIntoLines(para, 0, 0, width).lines;
}

test.each([
  ["right", 14],
  ["center", 7],
] as const)("#2886 ignores soft-wrap trailing spaces when aligned %s", (align, offset) => {
  const [first, second] = layout(align, "gamma");
  expect(second?.runs[0]?.text).toBe("gamma");
  expect(first?.x).toBeCloseTo(offset);
  expect(first?.runs.map((run) => run.text).join("")).toBe("Alpha beta ");
  expect(layout(align, "\ngamma")[0]?.x).toBeLessThan(offset);
  expect(layout(align, "")[0]?.x).toBeLessThan(offset);
});

test("#2886 stretches the interior space, not the trailing one, in justified soft wraps", () => {
  const [first] = layout("justify", "gamma");
  const beta = first?.runs.find((run) => run.text === "beta");
  expect((beta?.x ?? 0) + (beta?.width ?? 0)).toBeCloseTo(width);
});

test("#2883 justifies sparse lines with more than 18 extra points in one gap", () => {
  const avail = visible + 26;
  const para: DocxParagraph = {
    kind: "paragraph",
    align: "justify",
    indentLeft: 0,
    spaceBefore: 0,
    spaceAfter: 0,
    runs: [{ text: "Alpha beta Supercalifragilistic", style }],
  };
  const [first, ...rest] = layoutParagraphIntoLines(para, 0, 0, avail).lines;
  const lastWord = first?.runs.findLast((run) => run.text.trim());
  expect(lastWord?.text).toBe("beta");
  expect((lastWord?.x ?? 0) + (lastWord?.width ?? 0)).toBeCloseTo(avail);
  expect(rest.at(-1)?.runs[0]?.x).toBe(0);
});
