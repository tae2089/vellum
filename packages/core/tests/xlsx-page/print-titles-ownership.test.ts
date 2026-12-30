import { describe, expect, it } from "vitest";
import { parseXlsxPrintSettings } from "../../src/adapters/xlsx/xlsx-print-settings.js";
import type { XlsxSheet } from "../../src/adapters/xlsx/xlsx-types.js";

const sheetNames = ["S", "Q1, O'Brien!", "Unrelated"];
const titles = (refs: string, scope = "") =>
  `<definedName name="_xlnm.Print_Titles"${scope}>${refs}</definedName>`;

function settings(names: string) {
  const sheets = sheetNames.map((name) => `<sheet name="${name}"/>`).join("");
  const workbook = `<workbook><sheets>${sheets}</sheets><definedNames>${names}</definedNames></workbook>`;
  return sheetNames.map((name) => {
    const sheet = { name } as XlsxSheet;
    parseXlsxPrintSettings(workbook, "<worksheet/>", sheet, []);
    return sheet.printSettings;
  });
}

describe("XLSX workbook-scoped print titles", () => {
  it("applies both range types only to their owning sheet", () => {
    expect(settings(titles("S!$1:$2,S!$A:$B"))).toEqual([
      { titleRows: [0, 1], titleCols: [0, 1] },
      {},
      {},
    ]);
  });

  it("preserves a quoted sheet name and lets the local defined name override the global entry", () => {
    const workbookTitles = titles("S!$1:$2,'q1, O''Brien!'!$C:$D, S!$A:$B, 'q1, O''Brien!'!$3:$4");
    expect(settings(workbookTitles + titles("S!$5:$6", ' localSheetId="0"'))).toEqual([
      { titleRows: [4, 5] },
      { titleRows: [2, 3], titleCols: [2, 3] },
      {},
    ]);
  });
});
