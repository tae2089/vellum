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
});
