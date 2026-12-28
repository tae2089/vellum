import { describe, expect, it } from "vitest";
import type { DocxAnchor } from "../../src/adapters/docx/docx-anchor.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import type { DocxBlock } from "../../src/adapters/docx/docx-types.js";

const paragraph: DocxBlock = {
  kind: "paragraph",
  runs: [],
  headingLevel: null,
  align: "left",
  indentLeft: 0,
  spaceBefore: 0,
  spaceAfter: 0,
};

/** A 200pt cell with an 80x60pt anchored picture and two 20pt paragraphs. */
function lay(anchor: Partial<DocxAnchor>) {
  const picture: DocxBlock = {
    kind: "image",
    mediaPath: "a",
    widthPt: 80,
    heightPt: 60,
    floating: true,
    anchor: {
      relative: "column",
      align: "right",
      offset: 0,
      wrap: "square",
      behind: false,
      left: 6,
      right: 6,
      top: 0,
      bottom: 0,
      ...anchor,
    },
  };
  let first = true;
  const table = parseDocxTable(
    '<w:tbl><w:tblGrid><w:gridCol w:w="4240"/></w:tblGrid><w:tr><w:tc><w:p/><w:p/></w:tc></w:tr></w:tbl>',
    () => {
      const blocks = first ? [picture, paragraph] : [paragraph];
      first = false;
      return blocks;
    },
  );
  const lines: Array<[number, number]> = [];
  let image = { x: 0, y: 0 };
  let height = 0;
  layoutDocxTable(table, {
    startX: 0,
    contentWidth: 400,
    marginTop: 0,
    bottomLimit: 800,
    getY: () => 0,
    setY: (y) => {
      height = y;
    },
    newPage: () => {},
    pushCell: () => {},
    recordLines: () => {},
    pushImage: (item) => {
      image = { x: item.x, y: item.y };
    },
    layoutParagraph: (_, x, _y, width) => {
      lines.push([x, width]);
      return { lines: [], totalHeight: 20 };
    },
  });
  return { image, lines, height };
}

describe("DOCX floating pictures inside table cells (#2935)", () => {
  it("puts a right-aligned picture beside the text", () => {
    const { image, lines, height } = lay({});
    expect(image).toEqual({ x: 126, y: 0 });
    expect(lines).toEqual([
      [6, 114],
      [6, 114],
    ]);
    expect(height).toBe(60);
  });

  it("starts the text after a left picture", () => {
    expect(lay({ align: "left" }).lines[0]).toEqual([92, 114]);
  });

  it("goes below a top-and-bottom wrap and ignores wrapNone", () => {
    expect(lay({ wrap: "topBottom" }).height).toBe(100);
    expect(lay({ wrap: "none" }).lines[0]).toEqual([6, 200]);
  });
});
