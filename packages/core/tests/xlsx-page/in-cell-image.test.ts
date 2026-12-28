import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { inCellImageWorkbook } from "./in-cell-image-fixture.js";

test("follow value metadata to a local image while preserving non-image errors #2533", async () => {
  const loaded = await parseXlsxArchive(inCellImageWorkbook(), "images.xlsx");
  const sheet = loaded.sheets[0];
  expect(sheet?.inCellImages?.get(0)?.get(0)).toBe("xl/media/cell.png");
  expect(sheet?.cells.get("0:0")?.value).toBe("");
  expect(sheet?.cells.get("1:0")?.value).toBe("#VALUE!");
});

test("a broken image relationship warns without exposing a synthetic cell error #2533", async () => {
  const loaded = await parseXlsxArchive(inCellImageWorkbook(true), "images.xlsx");
  expect(loaded.sheets[0]?.cells.get("0:0")?.value).toBe("");
  expect(loaded.sheets[0]?.inCellImages?.size ?? 0).toBe(0);
  expect(loaded.warnings).toContain(documentWarnings.xlsxInCellImage);
});
