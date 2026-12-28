import { describe, expect, it } from "vitest";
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

describe("DOCX order of boxes and paragraphs in a cell (#2598)", () => {
  it("places a text box and a picture between their paragraphs", () => {
    const blocks: DocxBlock[][] = [
      [paragraph],
      [{ kind: "shape", shapeType: "rect", widthPt: 50, heightPt: 30 }],
      [paragraph],
      [{ kind: "image", mediaPath: "a", widthPt: 50, heightPt: 20 }],
    ];
    let next = 0;
    const table = parseDocxTable(
      "<w:tbl><w:tr><w:tc><w:p/><w:p/><w:p/><w:p/></w:tc></w:tr></w:tbl>",
      () => blocks[next++] ?? [],
    );
    const tops: number[] = [];
    let end = 0;
    layoutDocxTable(table, {
      startX: 0,
      contentWidth: 400,
      marginTop: 0,
      bottomLimit: 800,
      getY: () => 0,
      setY: (y) => {
        end = y;
      },
      newPage: () => {},
      pushCell: () => {},
      recordLines: () => {},
      pushShape: (shape) => tops.push(shape.y),
      pushImage: (image) => tops.push(image.y),
      layoutParagraph: (_, _x, y) => {
        tops.push(y);
        return { lines: [], totalHeight: 10 };
      },
    });
    // Paragraphs are laid out first, media when the row is placed.
    expect(tops.sort((a, b) => a - b)).toEqual([0, 10, 44, 54]);
    expect(end).toBe(78);
  });
});
