import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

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

test("XLSX shape search aligns with the painted text after rotation #2394", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text === "특이도형") {
        const point = this.getTransform().transformPoint({ x, y });
        this.canvas.dataset.center = JSON.stringify([
          point.x / this.canvas.width,
          point.y / this.canvas.height,
        ]);
      }
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  });
  await p.goto("/");
  const shape =
    "<xdr:sp><xdr:txBody><a:p><a:r><a:t>Office</a:t></a:r></a:p><a:p><a:r><a:t>특이도형</a:t></a:r></a:p></xdr:txBody></xdr:sp>";
  await p.locator("#file-picker").setInputFiles(drawing(anchor(1, 4, shape)));
  const canvas = p.locator(".page-slot canvas[data-center]").first();
  await expect(canvas).toBeVisible();
  await p.locator('[data-action="toggle-search"]').click();
  await p.locator(".search-input").fill("특이도형");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(p.locator(".search-count")).toContainText("1 / 1");
  const hit = p.locator(".search-hit.active").first();
  const original = await canvas.getAttribute("data-center");
  for (const rotated of [false, true]) {
    if (rotated) {
      await button(p, "Rotate").click();
      await expect(canvas).not.toHaveAttribute("data-center", original ?? "");
    }
    await expect
      .poll(async () => {
        const box = await canvas.boundingBox(),
          mark = await hit.boundingBox();
        if (!box || !mark) return 1000;
        const [x, y] = JSON.parse((await canvas.getAttribute("data-center")) ?? "[]");
        return Math.hypot(
          mark.x + mark.width / 2 - box.x - box.width * x,
          mark.y + mark.height / 2 - box.y - box.height * y,
        );
      })
      .toBeLessThan(2);
    if (!rotated && process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2394.png` });
  }
});
