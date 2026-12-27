import { expect, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

function tableWorkbook(first: string, explicit: boolean) {
  const ns = "http://schemas.openxmlformats.org";
  const main = `${ns}/spreadsheetml/2006/main`;
  const rel = `${ns}/officeDocument/2006/relationships`;
  const rows = Array.from({ length: 4 }, (_, i) => {
    const cells = ["A", "B", "C"].map((col, index) => {
      const bold = explicit && col === "B" && i > 0;
      const text = ["Outside", "Product", "Quantity"][index];
      return `<c r="${col}${i + 1}" t="inlineStr" s="${bold ? 1 : 0}"><is><t>${text}</t></is></c>`;
    });
    return `<row r="${i + 1}">${cells.join("")}</row>`;
  });
  const files = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Table" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="${main}"><fonts><font/><font><b/></font></fonts><cellXfs><xf/><xf fontId="1"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}" xmlns:r="${rel}"><sheetData>${rows.join("")}</sheetData><tableParts count="1"><tablePart r:id="table"/></tableParts></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="table" Type="${rel}/table" Target="../tables/table1.xml"/></Relationships>`,
    "xl/tables/table1.xml": `<table xmlns="${main}" ref="B1:C4" name="Inventory" displayName="Inventory" id="1"><tableStyleInfo name="TableStyleMedium2" showFirstColumn="${first}" showRowStripes="1"/></table>`,
  };
  return Buffer.from(
    buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    ),
  );
}

async function render(p: Page, first: string, explicit = false) {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "table.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: tableWorkbook(first, explicit),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate(
        (c: HTMLCanvasElement) =>
          c.width > 0 && c.height > 0 && c.getContext("2d")?.getImageData(4, 4, 1, 1).data[3],
      ),
    )
    .toBe(255);
  return canvas.screenshot();
}

test("a striped XLSX table starting in B emphasizes only its first column #2406", async ({
  page: p,
}, info) => {
  const plain = await render(p, "0");
  const explicit = await render(p, "0", true);
  expect(plain.equals(explicit)).toBe(false);
  expect((await render(p, "1")).equals(explicit)).toBe(true);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2406.png` });
});
