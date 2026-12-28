import { describe, expect, it } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../../src/adapters/xlsx/xlsx-renderer.js";
import { buildXlsxWithTables } from "../helpers/xlsx-package.js";

const STYLES =
  '<styleSheet><cellXfs><xf/><xf><alignment wrapText="1"/></xf></cellXfs></styleSheet>';
const cell = (ref: string) =>
  `<c r="${ref}" s="1" t="inlineStr"><is><t>a notice that fits the merged width in one line</t></is></c>`;

describe("#2924 wrapped text in merged cells", () => {
  it("does not make the row taller by the first column's width", async () => {
    const sheetData = `<sheetData><row r="1">${cell("A1")}</row><row r="2">${cell("A2")}</row></sheetData><mergeCells count="1"><mergeCell ref="A1:H1"/></mergeCells>`;
    const bytes = buildXlsxWithTables({ sheetData, stylesXml: STYLES, tables: [] });
    const sheet = (await parseXlsxArchive(bytes, "m.xlsx")).sheets[0];
    if (!sheet) throw new Error("no sheet");
    const [merged, plain] = computeXlsxGridLayout(sheet).rowHeights;
    expect(merged).toBeLessThan(30);
    expect(plain).toBeGreaterThan(40);
  });
});
