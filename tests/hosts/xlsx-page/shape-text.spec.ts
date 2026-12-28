import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer";
import { captureSheet } from "../xlsx-style-fixture";

const run = (s: string) => `<a:r><a:t>${s}</a:t></a:r>`;
function shape(x: number, width: number, para: string, body = "") {
  return `<xdr:absoluteAnchor><xdr:pos x="${x * 9525}" y="952500"/><xdr:ext cx="${width * 9525}" cy="952500"/><xdr:sp><xdr:spPr><a:solidFill><a:srgbClr val="E0ECFF"/></a:solidFill></xdr:spPr><xdr:txBody><a:bodyPr ${body}/><a:p>${para}</a:p></xdr:txBody></xdr:sp></xdr:absoluteAnchor>`;
}

test("shape canvas paints separate wrapped and explicit lines, a bullet and vertical Korean #2603", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      this.canvas.dataset.paint = `${this.canvas.dataset.paint ?? ""}${text}:${Math.round(y)}\n`;
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  });
  const files = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Shapes" sheetId="1" r:id="r1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": '<worksheet><drawing r:id="draw"/></worksheet>',
    "xl/worksheets/_rels/sheet1.xml.rels":
      '<Relationships><Relationship Id="draw" Target="../drawings/drawing.xml"/></Relationships>',
    "xl/drawings/drawing.xml": `<xdr:wsDr>${shape(50, 105, `${run("Long worksheet shape sentence")}<a:br/>${run("Break")}`)}${shape(185, 112, `<a:pPr><a:buChar char="•"/></a:pPr>${run("Bullet")}`)}${shape(325, 80, run("한글"), 'vert="eaVert"')}</xdr:wsDr>`,
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, contents]) => ({
      name,
      data: new TextEncoder().encode(contents),
    })),
  );
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "shape-text.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
  const canvas = p.locator(".viewport canvas").first();
  await expect(canvas).toHaveAttribute("data-paint", /Break:\d+/);
  await expect(canvas).toHaveAttribute("data-paint", /•(?: |:\d+)/);
  await expect(canvas).toHaveAttribute("data-paint", /한:\d+\n글:\d+/);
  await captureSheet(p, info, 2603);
});
