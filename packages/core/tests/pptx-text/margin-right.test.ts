import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const parse = (pPr: string, lst = "") => {
  const levels = parseShapeLstStyle(lst, new Map());
  const paragraph = parsePptxParagraph(
    `<a:p>${pPr}<a:r><a:t>aaaa bbbb cccc dddd</a:t></a:r></a:p>`,
    new Map(),
    1,
    new Map(),
    (lvl) => levels.get(lvl) ?? {},
  );
  if (!paragraph) throw new Error("no paragraph");
  return paragraph;
};
const texts = (paragraph: ReturnType<typeof parse>) => {
  const box: PptxTextBox = { x: 0, y: 0, width: 214.4, height: 99, paragraphs: [paragraph] };
  return layoutPptxTextBoxLines(box, (text) => text.length * 10).map((line) => line.text.trim());
};

describe("PPTX paragraph right margin #2557", () => {
  it("wraps before the right margin", () => {
    expect(texts(parse(""))).toEqual(["aaaa bbbb cccc dddd"]);
    expect(texts(parse('<a:pPr marR="1270000"/>'))).toEqual(["aaaa bbbb", "cccc dddd"]);
  });

  it("inherits the margin from a list style and lets the paragraph clear it", () => {
    const lst = '<a:lvl1pPr marR="1270000"/>';
    expect(texts(parse("", lst))).toHaveLength(2);
    expect(texts(parse('<a:pPr marR="0"/>', lst))).toHaveLength(1);
  });
});
