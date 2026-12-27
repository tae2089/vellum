import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function workbook() {
  const files = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="시트1" r:id="r1"/><sheet name="시트2" r:id="r2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
 <row r="1"><c r="A1"><f>HYPERLINK("https://example.com","링크")</f><v>링크</v></c></row>
 <row r="2"><c r="A2"><f>HYPERLINK("#시트2!A1","이동")</f><v>이동</v></c></row>
 <row r="3"><c r="A3"><f>HYPERLINK("file:///test","file")</f><v>file</v></c></row>
 </sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml":
      '<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>Destination</v></c></row></sheetData></worksheet>',
  };
  return {
    name: "formula.xlsx",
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
test("XLSX literal HYPERLINK formulas follow host navigation policy #2396", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(workbook());
  const viewer = p.locator("vellum-viewer");
  await expect(p.locator(".pdf-link")).toHaveCount(2);
  const clicked = await viewer.evaluateHandle((el) => {
    const uris: string[] = [];
    el.addEventListener("vellum-external-link", (e) => {
      e.preventDefault();
      uris.push((e as CustomEvent).detail.uri);
    });
    return uris;
  });
  const external = viewer.locator("a.pdf-link");
  await expect(external).toHaveAttribute("href", "https://example.com");
  await external.click();
  expect(await clicked.jsonValue()).toEqual(["https://example.com"]);
  await clicked.dispose();
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2396.png` });
  await viewer.locator("button.pdf-link").click();
  await expect(p.locator(".page-input")).toHaveValue("2");
  await expect(
    viewer.locator('.page-slot[data-page="1"] .text-layer').getByText("Destination"),
  ).toBeInViewport();
});
