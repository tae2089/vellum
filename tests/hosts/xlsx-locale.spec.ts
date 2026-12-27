import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

const codes = ["[$-412]AM/PM h:mm", "[DBNum1][$-411]General", "[$-411]ggge", "[$-411]e"];
const files = {
  "xl/workbook.xml":
    '<workbook><sheets><sheet name="Locale" sheetId="1" r:id="r1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/styles.xml": `<styleSheet><numFmts>${codes.map((code, i) => `<numFmt numFmtId="${i + 164}" formatCode="${code}"/>`).join("")}</numFmts><cellXfs><xf/>${codes.map((_, i) => `<xf numFmtId="${i + 164}"/>`).join("")}</cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet><cols><col min="1" max="4" width="25"/></cols><sheetData><row r="1"><c r="A1" s="1"><v>0.75</v></c><c r="B1" s="2"><v>1234</v></c><c r="C1" s="3"><v>45292</v></c><c r="D1" s="4"><v>45292</v></c></row></sheetData></worksheet>`,
};

test("XLSX Korean time, ideographic numbers and Japanese era #2403", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "locale.xlsx",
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
    "오후 6:00",
    "千二百三十四",
    "令和6",
    "6",
  ]);
  await evidence(p, 2403);
});
