import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";

const styles = parseXlsxStyles(
  '<styleSheet><cellXfs><xf/><xf><extLst><ext uri="{C7286773-470A-42A8-94C5-96B5CB345126}"><xfpb:xfComplement i="0"/></ext></extLst></xf></cellXfs></styleSheet>',
);
const cell = (attrs: string) =>
  parseXlsxCellBlock(attrs, "<v>1</v>", 0, 0, [], styles, false, new Map());

describe("#2756 checkbox cell format", () => {
  it("marks boolean cells, keeping their value for search and copy", () => {
    expect(cell('r="A1" s="1" t="b"')).toMatchObject({ value: "TRUE", checkbox: true });
    expect(cell('r="A1" t="b"')).not.toHaveProperty("checkbox");
    expect(cell('r="A1" s="1"')).not.toHaveProperty("checkbox");
  });
  it.each([
    ["<!-- :xfComplement -->", undefined],
    ['<extLst><ext uri=":xfComplement"/></extLst>', undefined],
    ["<![CDATA[<xfpb:xfComplement/>]]>", undefined],
    ["<extLst><ext><xfpb:xfComplementExtra/></ext></extLst>", undefined],
    ['<extLst><ext><alternate:xfComplement i="0"/></ext></extLst>', true],
    ['<extLst><ext><xfComplement i="0"></xfComplement></ext></extLst>', true],
  ])("uses an actual xfComplement element in the cell's style #4237 (%s)", (body, checkbox) => {
    const styles = parseXlsxStyles(
      `<styleSheet><cellXfs><xf>${body}</xf><xf/></cellXfs></styleSheet>`,
    );
    for (const [raw, value] of [
      ["1", "TRUE"],
      ["0", "FALSE"],
    ]) {
      const cell = parseXlsxCellBlock('t="b"', `<v>${raw}</v>`, 0, 0, [], styles, false, new Map());
      expect(cell).toMatchObject({ value });
      expect(cell?.checkbox).toBe(checkbox);
    }
    const otherCell = parseXlsxCellBlock(
      's="1" t="b"',
      "<v>1</v>",
      0,
      0,
      [],
      styles,
      false,
      new Map(),
    );
    expect(otherCell).toMatchObject({ value: "TRUE" });
    expect(otherCell).not.toHaveProperty("checkbox");
  });
});
