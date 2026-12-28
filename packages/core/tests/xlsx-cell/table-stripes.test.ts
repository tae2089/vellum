import { describe, expect, it } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { buildXlsxWithTables } from "../helpers/xlsx-package.js";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

async function fills(headerRows: number) {
  const table = `<table ${NS} id="1" name="T" displayName="T" ref="A1:A${4 + headerRows}" headerRowCount="${headerRows}"><tableStyleInfo name="TableStyleMedium9" showRowStripes="1"/></table>`;
  const bytes = buildXlsxWithTables({ sheetData: "<sheetData/>", tables: [table] });
  const cells = (await parseXlsxArchive(bytes, "t.xlsx")).sheets[0]?.cells;
  return [0, 1, 2, 3].map((row) => cells?.get(`${row + headerRows}:0`)?.fill);
}

describe("#2795 built-in table row stripes", () => {
  it.each([1, 0])("start on the first data row (headerRowCount=%i)", async (headerRows) => {
    const [first, second, third, fourth] = await fills(headerRows);
    expect(first).not.toBe(second);
    expect(third).toBe(first);
    expect(fourth).toBe(second);
    // Medium 9 bands the stripe with the darker of its two tints.
    expect(Number.parseInt((first ?? "").slice(1, 3), 16)).toBeLessThan(
      Number.parseInt((second ?? "").slice(1, 3), 16),
    );
  });
});
