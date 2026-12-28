import { describe, expect, it } from "vitest";
import type { LayoutCell } from "../../src/adapters/docx/docx-layout.js";
import { parseParagraphBoxProps } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";

const paragraph = (extra: Partial<DocxParagraph>): DocxParagraph => ({
  kind: "paragraph",
  runs: [],
  headingLevel: null,
  align: "left",
  indentLeft: 0,
  spaceBefore: 0,
  spaceAfter: 6,
  defaultSpaceAfter: true,
  ...extra,
});

function layout(paragraphs: DocxParagraph[]) {
  const table = parseDocxTable(
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>',
    () => paragraphs,
  );
  const cells: LayoutCell[] = [];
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
    pushCell: (cell) => cells.push(cell),
    recordLines: () => {},
    layoutParagraph: (_, x, y) => ({
      lines: [{ x, y, width: 10, height: 10, align: "left", runs: [] }],
      totalHeight: 10,
    }),
  });
  return { cells, end };
}

describe("DOCX paragraph formatting inside table cells (#2597)", () => {
  it("adds the spacing a document asks for, not the body default", () => {
    expect(layout([paragraph({})]).end).toBe(10);
    const spaced = paragraph({ spaceBefore: 4, spaceAfter: 8, defaultSpaceAfter: false });
    expect(layout([spaced]).end).toBe(22);
  });

  it("boxes shaded and bordered paragraphs, joining equal neighbours", () => {
    const boxed = paragraph({
      shading: "#ff0000",
      borders: { top: { color: "#0000ff", sizePt: 1 } },
    });
    const { cells } = layout([boxed, boxed, paragraph({})]);
    expect(cells).toHaveLength(2);
    expect(cells[1]).toMatchObject({
      y: 0,
      height: 20,
      shading: "#ff0000",
      borders: { top: { style: "single", color: "#0000ff", sizePt: 1 } },
    });
    expect(cells[1]?.lines).toHaveLength(2);
    expect(cells[0]?.lines).toHaveLength(1);
  });

  it("marks spacing nobody set", () => {
    const { styles } = parseStylesWithDefaults(
      '<w:style w:type="paragraph" w:styleId="S"><w:pPr><w:spacing w:after="160"/></w:pPr></w:style>',
    );
    const unset = (pPr: string, id = "") =>
      parseParagraphBoxProps(pPr, styles.get(id) ?? { headingLevel: null }).defaultSpaceAfter;
    expect(unset("")).toBe(true);
    expect(unset("", "S")).toBeUndefined();
    expect(unset('<w:spacing w:after="0"/>')).toBeUndefined();
  });
});
