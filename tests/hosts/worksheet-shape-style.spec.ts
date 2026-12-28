import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function workbook(sheet: string, files: Record<string, string>) {
  const entries = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": sheet,
    ...files,
  };
  return {
    name: "review.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(entries).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}

function drawing(objects: string) {
  return workbook(
    '<worksheet><sheetData><row r="9"><c r="G9"><v>1</v></c></row></sheetData><drawing r:id="d"/></worksheet>',
    {
      "xl/worksheets/_rels/sheet1.xml.rels":
        '<Relationships><Relationship Id="d" Target="../drawings/drawing1.xml"/></Relationships>',
      "xl/drawings/drawing1.xml": `<xdr:wsDr>${objects}</xdr:wsDr>`,
    },
  );
}

test("XLSX arrow keeps its rotation, gradient and text style #2405", async ({ page: p }, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text === "Arrow") {
        const t = this.getTransform();
        const sample = (dx: number, dy: number) => {
          const point = t.transformPoint({ x: x + dx, y: y + dy });
          return Array.from(this.getImageData(point.x, point.y, 1, 1).data).slice(0, 3);
        };
        this.canvas.dataset.arrow = JSON.stringify({
          font: this.font,
          color: this.fillStyle,
          angle: Math.atan2(t.b, t.a),
          left: sample(-70, 0),
          right: sample(70, 0),
          outside: sample(-70, -40),
        });
      }
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  });
  const shape = `<xdr:absoluteAnchor><xdr:pos x="952500" y="762000"/><xdr:ext cx="1905000" cy="952500"/>
 <xdr:sp><xdr:spPr><a:xfrm rot="5400000"/><a:prstGeom prst="rightArrow"/>
 <a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="0000FF"/></a:gs><a:gs pos="100000"><a:srgbClr val="00FF00"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></xdr:spPr>
 <xdr:txBody><a:bodyPr anchor="ctr"/><a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1" sz="1350"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Arrow</a:t></a:r></a:p></xdr:txBody>
 </xdr:sp></xdr:absoluteAnchor>`;
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(drawing(shape));
  const canvas = p.locator(".page-slot canvas[data-arrow]").first();
  await expect(canvas).toBeVisible();
  const { font, color, angle, left, right, outside } = JSON.parse(
    (await canvas.getAttribute("data-arrow")) ?? "{}",
  );
  expect(font).toMatch(/(bold|700).*18px/);
  expect(color).toBe("#ff0000");
  expect(angle).toBeCloseTo(Math.PI / 2);
  expect(left[2] - left[1]).toBeGreaterThan(100);
  expect(right[1] - right[2]).toBeGreaterThan(100);
  expect(outside[0]).toBeGreaterThan(100);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2405.png` });
});
