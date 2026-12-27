import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button, evidence } from "./edit-fixture";

const views = ['showZeros="0"', 'showFormulas="1" showZeros="false"', ""];
const files: Record<string, string> = {
  "xl/workbook.xml": `<workbook><sheets>${views.map((_, i) => `<sheet name="View ${i + 1}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join("")}</sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships>${views.map((_, i) => `<Relationship Id="r${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
};
views.forEach((flags, i) => {
  files[`xl/worksheets/sheet${i + 1}.xml`] =
    `<worksheet><sheetViews><sheetView workbookViewId="0" ${flags}/></sheetViews><sheetData>
 <row r="1"><c r="A1"><v>0</v></c><c r="B1"><f>1+2</f><v>3</v></c><c r="C1"><f>4-4</f><v>0</v></c><c r="D1" t="str"><v>0</v></c></row>
 </sheetData></worksheet>`;
});

test("XLSX sheet view hides numeric zeros and displays formulas locally #2401", async ({
  page: p,
}) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "views.xlsx",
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
  for (const [index, texts] of [
    ["3", "0"],
    ["=1+2", "=4-4", "0"],
    ["0", "3", "0", "0"],
  ].entries()) {
    await button(p, `Page ${index + 1}`).click();
    const layer = p.locator(`.page-slot[data-page="${index}"] .text-layer`);
    await expect(layer.locator("span")).toHaveText(texts);
    if (index === 1) await evidence(p, 2401);
  }
});
