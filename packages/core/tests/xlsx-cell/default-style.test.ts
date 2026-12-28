import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";

const styles = parseXlsxStyles(
  '<styleSheet><fonts><font><b/><sz val="16"/><color rgb="FFFF0000"/></font></fonts><fills><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><cellXfs><xf numFmtId="4"><alignment horizontal="center" vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>',
);
const parse = (attrs: string) =>
  parseXlsxCellBlock(attrs, "<v>1234.5</v>", 0, 0, [], styles, false, new Map());

describe("#2896 a cell without a style number", () => {
  it("uses the workbook's first cell format", () => {
    const plain = parse('r="A1"');
    expect(plain).toEqual(parse('r="A1" s="0"'));
    expect(plain).toMatchObject({ value: "1,234.50", bold: true, fontSize: 16, wrapText: true });
  });
});
