import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import type { DocxStyleDef } from "../../src/adapters/docx/docx-types.js";

const { tableStyles } = parseStylesWithDefaults(
  '<w:style w:type="paragraph" w:styleId="Right"><w:pPr><w:jc w:val="right"/></w:pPr></w:style>' +
    '<w:style w:type="table" w:styleId="Base"><w:pPr><w:jc w:val="center"/></w:pPr>' +
    '<w:rPr><w:b/><w:color w:val="00FF00"/></w:rPr>' +
    '<w:tcPr><w:shd w:fill="DDEEFF"/><w:vAlign w:val="bottom"/></w:tcPr>' +
    '<w:tblStylePr w:type="firstRow"><w:rPr><w:color w:val="FF0000"/></w:rPr></w:tblStylePr></w:style>' +
    '<w:style w:type="table" w:styleId="Child"><w:basedOn w:val="Base"/><w:rPr><w:i/></w:rPr></w:style>' +
    '<w:style w:type="table" w:styleId="Regions"><w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr><w:tcPr><w:shd w:fill="000000"/></w:tcPr></w:tblStylePr></w:style>',
);

function parse(styleId: string, paragraphs: Array<[pPr: string, tcPr?: string]>) {
  const seen: Array<Partial<DocxStyleDef> | undefined> = [];
  const rows = paragraphs.map(
    ([pPr, tcPr = ""]) =>
      `<w:tr><w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:pPr>${pPr}</w:pPr></w:p></w:tc></w:tr>`,
  );
  const table = parseDocxTable(
    `<w:tbl><w:tblPr><w:tblStyle w:val="${styleId}"/><w:tblLook w:firstRow="1"/></w:tblPr>${rows.join("")}</w:tbl>`,
    (_, style) => {
      seen.push(style);
      return [
        {
          kind: "paragraph",
          runs: [],
          headingLevel: null,
          align: "left",
          indentLeft: 0,
          spaceBefore: 0,
          spaceAfter: 0,
        },
      ];
    },
    tableStyles,
  );
  const cells = table.rows.map((row) => row[0]);
  return { seen, cells };
}

describe("DOCX whole-table style formatting (#2771)", () => {
  it("formats every cell and lets a first row override it", () => {
    const { seen, cells } = parse("Child", [[""], [""]]);
    expect(seen).toEqual([
      { bold: true, italic: true, color: "#ff0000" },
      { bold: true, italic: true, color: "#00ff00" },
    ]);
    for (const cell of cells) {
      expect(cell).toMatchObject({ shading: "#ddeeff", vAlign: "bottom" });
      expect(cell?.paragraphs[0]?.align).toBe("center");
    }
  });

  it("ranks direct and paragraph style formatting above the table style", () => {
    const { cells } = parse("Base", [
      ['<w:jc w:val="left"/>'],
      ['<w:pStyle w:val="Right"/>', '<w:shd w:fill="FF0000"/><w:vAlign w:val="top"/>'],
    ]);
    // The stub returns "left": the table must not overwrite either paragraph.
    expect(cells.map((cell) => cell?.paragraphs[0]?.align)).toEqual(["left", "left"]);
    expect(cells[1]?.shading).toBe("#ff0000");
    expect(cells[1]?.vAlign).toBeUndefined();
  });

  it("does not leak a conditional region into the whole table", () => {
    const { seen, cells } = parse("Regions", [[""], [""]]);
    expect(seen[1]).toBeUndefined();
    expect(cells[1]?.shading).toBeUndefined();
  });
});
