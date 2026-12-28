import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats } from "./float-fixture";

const chart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:spPr><a:solidFill><a:srgbClr val="DC143C"/></a:solidFill></c:spPr><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
const paragraph = (jc: string) =>
  `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r><w:drawing><wp:inline><wp:extent cx="${emu(180)}" cy="${emu(90)}"/><a:graphic><a:graphicData><c:chart r:id="ch"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

test("#2867 DOCX inline charts follow paragraph alignment", async ({ page: p }, info) => {
  await openFloats(p, `<w:p><w:r><w:t>Charts</w:t></w:r></w:p>${paragraph("right")}`, {
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="ch" Type="chart" Target="charts/chart1.xml"/></Relationships>',
    "word/charts/chart1.xml": chart,
  });
  // The share of the page width where the chart's crimson bar starts.
  const start = () =>
    p
      .locator('.page-slot[data-page="0"] canvas')
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
        let left = c.width;
        for (let i = 0; data && i < data.length; i += 4)
          if (data[i] === 220 && data[i + 1] === 20) left = Math.min(left, (i / 4) % c.width);
        return left / c.width;
      });
  // A right-aligned 180pt chart starts 361pt into the 595pt page.
  await expect.poll(start).toBeGreaterThan(361 / 595);
  await captureTable(p, info, 2867);
});
