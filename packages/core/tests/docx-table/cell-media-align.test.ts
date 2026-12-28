import { describe, expect, it } from "vitest";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

/** Left edge of a 60pt picture in a 200pt wide cell (6pt side margins). */
function left(pPr: string, align?: "center" | "right") {
  const table = parseDocxTable(
    `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr>${pPr}</w:pPr></w:p></w:tc></w:tr></w:tbl>`,
    () => [
      { kind: "image", mediaPath: "a", widthPt: 60, heightPt: 30, ...(align ? { align } : {}) },
    ],
  );
  let x = Number.NaN;
  layoutDocxTable(table, {
    startX: 0,
    contentWidth: 400,
    marginTop: 0,
    bottomLimit: 800,
    getY: () => 0,
    setY: () => {},
    newPage: () => {},
    pushCell: () => {},
    recordLines: () => {},
    pushImage: (image) => {
      x = image.x;
    },
    layoutParagraph: () => ({ lines: [], totalHeight: 0 }),
  });
  return x;
}

describe("DOCX pictures inside table cells (#2863)", () => {
  it("follows the paragraph alignment and indents", () => {
    expect(left("")).toBe(6);
    expect(left("", "center")).toBe(70);
    expect(left("", "right")).toBe(134);
    expect(left('<w:ind w:left="1000"/>')).toBe(56);
    expect(left('<w:ind w:right="1000"/>', "right")).toBe(84);
  });
});
