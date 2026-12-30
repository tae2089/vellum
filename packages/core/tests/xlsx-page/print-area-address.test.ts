import { describe, expect, it } from "vitest";
import { parseXlsxPrintSettings } from "../../src/adapters/xlsx/xlsx-print-settings.js";
import type { XlsxSheet } from "../../src/adapters/xlsx/xlsx-types.js";
import { documentWarnings } from "../../src/document-warnings.js";

const parseArea = (ref: string) => {
  const sheet = { name: "S" } as XlsxSheet;
  const warnings: string[] = [];
  parseXlsxPrintSettings(
    `<workbook><sheets><sheet name="S"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">S!${ref}</definedName></definedNames></workbook>`,
    "<worksheet/>",
    sheet,
    warnings,
  );
  return { area: sheet.printArea, warnings };
};

describe("XLSX print area worksheet limits #4258", () => {
  it.each(["$A$0:$B$2", "$XFE$1:$XFF$2", "$A$1048577", "$A:$B$2"])(
    "skips an invalid area %s",
    (ref) => {
      expect(parseArea(ref)).toEqual({
        area: undefined,
        warnings: [documentWarnings.xlsxPrintArea],
      });
    },
  );

  it.each([
    ["$A:$B", { startRow: 0, startCol: 0, endRow: 1_048_575, endCol: 1 }],
    ["$1:$2", { startRow: 0, startCol: 0, endRow: 1, endCol: 16_383 }],
    ["$XFD$1048576", { startRow: 1_048_575, startCol: 16_383, endRow: 1_048_575, endCol: 16_383 }],
  ])("keeps a valid area %s", (ref, area) => {
    expect(parseArea(ref)).toEqual({ area, warnings: [] });
  });

  it("keeps the valid portion of a list and reports the invalid portion", () => {
    expect(parseArea("$A$1:$B$2,S!$A$0")).toEqual({
      area: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 },
      warnings: [documentWarnings.xlsxPrintArea],
    });
  });
});
