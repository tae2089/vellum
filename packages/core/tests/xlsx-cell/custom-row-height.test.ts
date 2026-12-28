import { describe, expect, it } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../../src/adapters/xlsx/xlsx-renderer.js";
import { buildXlsxWithTables } from "../helpers/xlsx-package.js";

const STYLES =
  '<styleSheet><cellXfs><xf/><xf><alignment wrapText="1"/></xf></cellXfs></styleSheet>';
const TEXT = "a long memo that needs many lines in a narrow column ".repeat(3);
const row = (r: number, attrs: string) =>
  `<row r="${r}" ${attrs}><c r="A${r}" s="1" t="inlineStr"><is><t>${TEXT}</t></is></c></row>`;

describe("#2849 a row height set by hand", () => {
  it("is kept although wrapped text needs more", async () => {
    const sheetData = `<sheetData>${row(1, 'ht="30" customHeight="1"')}${row(2, 'ht="30"')}${row(3, "")}</sheetData>`;
    const bytes = buildXlsxWithTables({ sheetData, stylesXml: STYLES, tables: [] });
    const sheet = (await parseXlsxArchive(bytes, "h.xlsx")).sheets[0];
    if (!sheet) throw new Error("no sheet");
    const [custom, stored, automatic] = computeXlsxGridLayout(sheet).rowHeights;
    expect(custom).toBe(40);
    expect(stored).toBeGreaterThan(40);
    expect(automatic).toBeGreaterThan(40);
  });
});
