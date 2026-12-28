import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { buildParagraphBlocksFromSegments } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxBlock, DocxRun } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const picture: DocxRun = {
  text: "",
  style: {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    fontSize: 11,
    color: "#000000",
    highlight: null,
    fontFamily: "sans-serif",
    inline: { kind: "image", mediaPath: "a.png", widthPt: 100, heightPt: 50 },
  },
};
const meta = {
  headingLevel: null,
  align: "left" as const,
  indentLeft: 0,
  firstLineIndent: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  defaultFontSize: 11,
};
const blocks = (extra: object): DocxBlock[] =>
  buildParagraphBlocksFromSegments(
    [{ kind: "runs", runs: [{ ...picture }] }],
    { ...meta, ...extra },
    false,
  );
function images(list: DocxBlock[]) {
  const doc = parsedDocx([]);
  doc.blocks.push(...list);
  return layoutDocxDocument(doc).pages.map((page) => page.images.map((i) => [i.x, i.y]));
}

describe("#2862 a paragraph that holds only a picture", () => {
  it("applies indents, spacing, borders and the list marker", () => {
    expect(images(blocks({ indentLeft: 72, spaceBefore: 40 }))).toEqual([[[126, 94]]]);
    const [paragraph] = blocks({ shading: "#ffff00", listMarker: "1." });
    expect(paragraph).toMatchObject({
      kind: "paragraph",
      shading: "#ffff00",
      listMarker: "1.",
    });
  });

  it("stacks pictures without spacing of their own", () => {
    const [[first, second] = []] = images([...blocks({}), ...blocks({})]);
    expect((second?.[1] ?? 0) - (first?.[1] ?? 0)).toBeLessThan(56);
  });
});

describe("#2868 page break before a picture", () => {
  it("starts the picture on the next page", () => {
    const text = parsedDocx(["Body"]).blocks;
    const [first, second] = images([...text, ...blocks({ pageBreakBefore: true })]);
    expect(first).toEqual([]);
    expect(second).toEqual([[54, 54]]);
  });
});
