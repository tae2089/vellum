import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { barChart, chartSlide, chartXml, series } from "./chart-deck";

const at = (tag: string, x: number, y: number) =>
  `<cdr:${tag}><cdr:x>${x}</cdr:x><cdr:y>${y}</cdr:y></cdr:${tag}>`;

test("PPTX chart draws its user shapes #3393", async ({ page: p }, info) => {
  const months = ["Jan", "Feb"];
  const chart = chartXml(barChart(series(0, "North", months, [8, 14]))).replace(
    "</c:chartSpace>",
    '<c:userShapes r:id="rId7"/></c:chartSpace>',
  );
  const slide = chartSlide(chart);
  const shape = `<c:userShapes><cdr:relSizeAnchor>${at("from", 0.1, 0.05)}${at("to", 0.4, 0.25)}<cdr:sp><cdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></cdr:spPr></cdr:sp></cdr:relSizeAnchor></c:userShapes>`;
  await openSlide(p, slide.tree, {
    ...slide.files,
    "ppt/charts/_rels/chart1.xml.rels":
      '<Relationships><Relationship Id="rId7" Type="x/chartUserShapes" Target="../drawings/drawing1.xml"/></Relationships>',
    "ppt/drawings/drawing1.xml": shape,
  });
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
        let count = 0;
        for (let i = 0; i < (data?.length ?? 0); i += 4) {
          if ((data?.[i] ?? 0) > 240 && (data?.[i + 1] ?? 255) < 20 && (data?.[i + 2] ?? 0) > 240) {
            count += 1;
          }
        }
        return count;
      }),
    )
    .toBeGreaterThan(1000);
  await captureSlide(p, info, 3393);
});
