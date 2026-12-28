import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";

const ns = "http://schemas.openxmlformats.org";
const main = `${ns}/spreadsheetml/2006/main`;
const rel = `${ns}/officeDocument/2006/relationships`;
const a = `${ns}/drawingml/2006/main`;
const link = (id: string, type: string, target: string) =>
  `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="${id}" Type="${rel}/${type}" Target="${target}"/></Relationships>`;

const files = {
  "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
  "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Chart" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/theme" Target="theme/theme1.xml"/></Relationships>`,
  "xl/styles.xml": `<styleSheet xmlns="${main}"><cellXfs><xf/></cellXfs></styleSheet>`,
  "xl/theme/theme1.xml": `<a:theme xmlns:a="${a}"><a:themeElements><a:clrScheme name="t"><a:accent2><a:srgbClr val="00B050"/></a:accent2></a:clrScheme></a:themeElements></a:theme>`,
  "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}" xmlns:r="${rel}"><sheetData/><drawing r:id="d"/></worksheet>`,
  "xl/worksheets/_rels/sheet1.xml.rels": link("d", "drawing", "../drawings/drawing1.xml"),
  "xl/drawings/drawing1.xml": `<xdr:wsDr xmlns:xdr="${ns}/drawingml/2006/spreadsheetDrawing" xmlns:a="${a}" xmlns:r="${rel}" xmlns:c="${ns}/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>0</xdr:row></xdr:from><xdr:to><xdr:col>6</xdr:col><xdr:row>14</xdr:row></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData uri="${ns}/drawingml/2006/chart"><c:chart r:id="c"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`,
  "xl/drawings/_rels/drawing1.xml.rels": link("c", "chart", "../charts/chart1.xml"),
  "xl/charts/chart1.xml": `<c:chartSpace xmlns:c="${ns}/drawingml/2006/chart" xmlns:a="${a}"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr><c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>3</c:v></c:pt><c:pt idx="1"><c:v>5</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
};

test("#2521 XLSX chart series take the workbook's theme colour", async ({ page: p }) => {
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "chart.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(bytes),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const greens = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        let count = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i] === 0 && data[i + 1] === 0xb0 && data[i + 2] === 0x50) count++;
        return count;
      });
  await expect.poll(greens).toBeGreaterThan(500);
  if (process.env.VELLUM_EVIDENCE)
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2521-xlsx.png` });
});
