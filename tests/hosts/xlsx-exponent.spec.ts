import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

const files = {
  "xl/workbook.xml":
    '<workbook><sheets><sheet name="Exponents" sheetId="1" r:id="r1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/styles.xml":
    '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="48"/><xf numFmtId="11"/></cellXfs></styleSheet>',
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>123456</v></c><c r="B1"><v>1e-7</v></c><c r="C1"><v>1e+21</v></c><c r="D1" s="2"><v>12345</v></c></row></sheetData></worksheet>`,
};

test("XLSX engineering, General and scientific exponents #2402", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "exponents.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, data]) => ({
          name,
          data: new TextEncoder().encode(data),
        })),
      ),
    ),
  });
  await expect(p.locator(".page-slot .text-layer span")).toHaveText([
    "123.5E+3",
    "1E-07",
    "1E+21",
    "1.23E+04",
  ]);
  await evidence(p, 2402);
});
