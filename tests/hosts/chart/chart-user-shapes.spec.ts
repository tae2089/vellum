import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2577 an unsupported picture in a chart drawing still produces a notice", async ({
  page,
}, info) => {
  const enc = (xml: string) => new TextEncoder().encode(xml);
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([5, 8])}</c:barChart>`,
    500,
    300,
    "",
    '<c:userShapes r:id="rIdDrawing"/>',
    {
      "ppt/charts/_rels/chart1.xml.rels": enc(
        '<Relationships><Relationship Id="rIdDrawing" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartUserShapes" Target="../drawings/drawing1.xml"/></Relationships>',
      ),
      "ppt/drawings/drawing1.xml": enc(
        '<cdr:userShapes xmlns:cdr="http://schemas.openxmlformats.org/drawingml/2006/chartDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><cdr:relSizeAnchor><cdr:from><cdr:x>0.1</cdr:x><cdr:y>0.1</cdr:y></cdr:from><cdr:to><cdr:x>0.4</cdr:x><cdr:y>0.4</cdr:y></cdr:to><cdr:pic><cdr:nvPicPr><cdr:cNvPr id="1" name="Chart picture"/><cdr:cNvPicPr/></cdr:nvPicPr><cdr:blipFill><a:blip/><a:stretch><a:fillRect/></a:stretch></cdr:blipFill><cdr:spPr><a:prstGeom prst="rect"/></cdr:spPr></cdr:pic></cdr:relSizeAnchor></cdr:userShapes>',
      ),
    },
  );
  const notice = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    return ctx
      .getImageData(Math.round(40 * s), Math.round(41 * s), Math.round(500 * s), Math.round(16 * s))
      .data.filter(
        (r, i, d) =>
          i % 4 === 0 && r >= 100 && r < 180 && (d[i + 1] ?? 255) < 90 && (d[i + 2] ?? 255) < 60,
      ).length;
  });
  expect(notice).toBeGreaterThan(20);
  await captureSlide(page, info, 2577);
});
