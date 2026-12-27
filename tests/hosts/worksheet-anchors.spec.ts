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

function anchor(start: number, end: number, body: string, row = 1, last = 7) {
  return `<xdr:twoCellAnchor><xdr:from><xdr:col>${start}</xdr:col><xdr:row>${row}</xdr:row></xdr:from>
 <xdr:to><xdr:col>${end}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${last}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>${body}</xdr:twoCellAnchor>`;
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

test("XLSX adjacent drawing anchors stop at the next cell boundary #2393", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.strokeRect;
    CanvasRenderingContext2D.prototype.strokeRect = function (x, y, w, h) {
      if (this.strokeStyle === "#64748b") {
        const drawn = JSON.parse(this.canvas.dataset.shapes ?? "[]");
        drawn.push([x, y, w, h]);
        this.canvas.dataset.shapes = JSON.stringify(drawn);
      }
      draw.call(this, x, y, w, h);
    };
  });
  const shape = (text: string, color: string) =>
    `<xdr:sp><xdr:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></xdr:spPr><xdr:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`;
  await p.goto("/");
  await p
    .locator("#file-picker")
    .setInputFiles(
      drawing(
        anchor(0, 2, shape("First", "B1E4E6")) +
          anchor(2, 4, shape("Second", "FFE3AD")) +
          anchor(0, 2, shape("Third", "C2DDFF"), 7, 9),
      ),
    );
  const canvas = p.locator(".page-slot canvas[data-shapes]").first();
  await expect(canvas).toBeVisible();
  const [first, second, third] = JSON.parse((await canvas.getAttribute("data-shapes")) ?? "[]");
  expect(first[0] + first[2]).toBeCloseTo(second[0]);
  expect(first[1] + first[3]).toBeCloseTo(third[1]);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2393.png` });
});
