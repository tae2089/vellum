import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function workbook() {
  const files = {
    "xl/workbook.xml": `<workbook><sheets><sheet name="시트1" r:id="r1"/><sheet name="시트2" r:id="r2"/></sheets>
    <definedNames><definedName name="정의이름">'시트2'!$B$450</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
    <row r="1"><c r="A1" t="str"><v>Named</v></c></row>
    <row r="2"><c r="A2" t="str"><v>Same sheet</v></c></row>
    <row r="3"><c r="A3" t="str"><v>Other sheet</v></c></row>
    <row r="60"><c r="A60" t="str"><v>Hello60</v></c></row>
    </sheetData><hyperlinks><hyperlink ref="A1" location="정의이름"/><hyperlink ref="A2" location="A60"/><hyperlink ref="A3" location="'시트2'!C80"/></hyperlinks></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet><sheetData>
    <row r="80"><c r="C80" t="str"><v>Hello80</v></c></row>
    <row r="450"><c r="B450" t="str"><v>Hello450</v></c></row>
    </sheetData></worksheet>`,
  };
  return {
    name: "destination.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}

test("XLSX links reveal the target cell on the correct page #2395", async ({ page: p }, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(workbook());
  const links = p.locator('.page-slot[data-page="0"] button.pdf-link');
  await expect(links).toHaveCount(3);
  for (const [pageIndex, row] of [
    [0, 60],
    [1, 80],
    [2, 450],
  ] as const) {
    await p.locator(`button.pdf-link[data-dest-page="${pageIndex}"]`).click();
    await expect(p.locator(".page-input")).toHaveValue(String(pageIndex + 1));
    const target = p
      .locator(`.page-slot[data-page="${pageIndex}"] .text-layer`)
      .getByText(`Hello${row}`, { exact: true });
    await expect(target).toBeInViewport({ ratio: 0.9 });
    if (
      row === 80 &&
      process.env.VELLUM_EVIDENCE &&
      ["wc", "wc-chromium"].includes(info.project.name)
    )
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2395.png` });
    if (row !== 450) {
      await p.getByRole("button", { name: "Page 1", exact: true }).click();
      await expect(links.first()).toBeInViewport();
    }
  }
});
