import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { sheetBackgroundWorkbook } from "./sheet-background-fixture.js";

test("load the sheet picture as a background, not a cell drawing #2473", async () => {
  const loaded = await parseXlsxArchive(sheetBackgroundWorkbook(), "sheet.xlsx");
  expect(loaded.sheets[0]?.backgroundPicture).toBe("xl/media/tile.png");
  expect(loaded.sheets[0]?.images ?? []).toHaveLength(0);
  expect(loaded.warnings ?? []).not.toContain(documentWarnings.xlsxSheetBackground);
});

test("unresolved worksheet backgrounds have a warning #2473", async () => {
  const loaded = await parseXlsxArchive(sheetBackgroundWorkbook(true), "sheet.xlsx");
  expect(loaded.sheets[0]?.backgroundPicture).toBeUndefined();
  expect(loaded.warnings).toContain(documentWarnings.xlsxSheetBackground);
});
