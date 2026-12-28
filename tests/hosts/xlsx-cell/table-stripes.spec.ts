import { expect, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function tableWorkbook(headerRows: number) {
  const ns = "http://schemas.openxmlformats.org";
  const main = `${ns}/spreadsheetml/2006/main`;
  const rel = `${ns}/officeDocument/2006/relationships`;
  const rows = Array.from(
    { length: 4 + headerRows },
    (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t></t></is></c></row>`,
  ).join("");
  const files = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Table" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}" xmlns:r="${rel}"><sheetData>${rows}</sheetData><tableParts count="1"><tablePart r:id="table"/></tableParts></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="table" Type="${rel}/table" Target="../tables/table1.xml"/></Relationships>`,
    "xl/tables/table1.xml": `<table xmlns="${main}" ref="A1:A${4 + headerRows}" headerRowCount="${headerRows}" name="T" displayName="T" id="1"><tableStyleInfo name="TableStyleMedium9" showRowStripes="1"/></table>`,
  };
  return Buffer.from(
    buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    ),
  );
}

/** Red channel of each tinted row of column A, from the top. */
async function rowTints(p: Page, headerRows: number) {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "table.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: tableWorkbook(headerRows),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const canvas = p.locator(".viewport canvas").first();
  const read = () =>
    canvas.evaluate((c: HTMLCanvasElement) => {
      const scale = c.width / c.clientWidth;
      const column = c.getContext("2d")?.getImageData(Math.round(100 * scale), 0, 1, c.height).data;
      const bands: { red: number; height: number }[] = [];
      for (let y = 0; y < c.height; y++) {
        const [r = 0, , b = 0] = column?.slice(y * 4, y * 4 + 3) ?? [];
        // Only the table's blue fills: the page, its title and the column letters are nearly grey.
        if (b - r < 15) continue;
        const last = bands.at(-1);
        if (last && last.red === r) last.height++;
        else bands.push({ red: r, height: 1 });
      }
      return bands.filter((band) => band.height > 10 * scale).map((band) => band.red);
    });
  await expect.poll(async () => (await read()).length).toBeGreaterThanOrEqual(4);
  return read();
}

test("#2795 a built-in table style stripes the first data row", async ({ page: p }, info) => {
  for (const headerRows of [0, 1]) {
    const tints = await rowTints(p, headerRows);
    const [first = 0, second = 0, third, fourth] = tints.slice(-4);
    expect(first).toBeLessThan(second);
    expect(third).toBe(first);
    expect(fourth).toBe(second);
  }
  await captureSheet(p, info, 2795);
});
