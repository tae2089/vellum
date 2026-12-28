import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { createUnstoredCell, resolveXlsxBandStyle } from "../../src/adapters/xlsx/xlsx-cols.js";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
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

describe("#3477 the fill of the default cell style", () => {
  const bytes = (cellXfs: string, sheet: string) => {
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const files = {
      "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/styles.xml": `<styleSheet xmlns="${main}"><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills>${cellXfs}</styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}">${sheet}</worksheet>`,
    };
    return buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    );
  };
  const sheetOf = async (cellXfs: string, sheet: string) =>
    (await parseXlsxArchive(bytes(cellXfs, sheet), "a.xlsx")).sheets[0];
  const data =
    '<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="C3"><v>2</v></c></row></sheetData>';

  it("fills cells the file does not store, under rows and columns that have their own", async () => {
    const sheet = await sheetOf(
      '<cellXfs><xf fillId="1"/><xf fillId="2"/></cellXfs>',
      `<cols><col min="2" max="2" style="1" width="9"/></cols>${data}`,
    );
    if (!sheet) throw new Error("no sheet");
    expect(resolveXlsxBandStyle(sheet, 1, 0)?.fill).toBe("#ffff00");
    expect(resolveXlsxBandStyle(sheet, 500, 500)?.fill).toBe("#ffff00");
    expect(resolveXlsxBandStyle(sheet, 1, 1)?.fill).toBe("#00ff00");
    expect(createUnstoredCell(sheet, 9, 9).fill).toBe("#ffff00");
  });

  it("adds nothing when the default style is plain", async () => {
    const sheet = await sheetOf("<cellXfs><xf/></cellXfs>", data);
    if (!sheet) throw new Error("no sheet");
    expect(sheet.colStyleRanges).toBeUndefined();
    expect(resolveXlsxBandStyle(sheet, 1, 0)).toBeUndefined();
  });
});
