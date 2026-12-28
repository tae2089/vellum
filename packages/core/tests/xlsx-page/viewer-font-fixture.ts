import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

export const wrapSample = "iiii iiiii iiiii";
export const wideFont = "Vellum Wide Test";
export const fontManifest = {
  fontList: [{ id: "wide-test", family: wideFont, file: "wide.ttf", weight: "400" }],
  fallback: "wide-test",
};

export function viewerFontWorkbook() {
  const files = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="활동 기록" sheetId="1" r:id="s"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="s" Target="worksheets/sheet1.xml"/><Relationship Id="styles" Target="styles.xml"/></Relationships>',
    "xl/styles.xml":
      '<styleSheet><fonts count="1"><font><sz val="12"/></font></fonts><cellXfs count="2"><xf fontId="0"/><xf fontId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml": `<worksheet><cols><col min="1" max="1" width="13"/></cols><sheetData><row r="1"><c r="A1" s="1" t="str"><v>${wrapSample}</v></c></row><row r="2"><c r="A2" t="str"><v>다음 행</v></c></row><row r="3" ht="8" customHeight="1"><c r="A3" s="1" t="str"><v>${wrapSample}</v></c></row></sheetData></worksheet>`,
  };
  return buildStoredZip(
    Object.entries(files).map(([name, contents]) => ({
      name,
      data: new TextEncoder().encode(contents),
    })),
  );
}
