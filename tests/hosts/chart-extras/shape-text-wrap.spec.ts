import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { barChart, chartSlide, chartXml, series } from "./chart-deck";

const at = (tag: string, x: number, y: number) =>
  `<cdr:${tag}><cdr:x>${x}</cdr:x><cdr:y>${y}</cdr:y></cdr:${tag}>`;

test("#3736 PPTX chart text box wraps long text", async ({ page: p }, info) => {
  const chart = chartXml(barChart(series(0, "North", ["Jan", "Feb"], [8, 14]))).replace(
    "</c:chartSpace>",
    '<c:userShapes r:id="rId7"/></c:chartSpace>',
  );
  const slide = chartSlide(chart);
  const text = "word ".repeat(30);
  const shape = `<c:userShapes><cdr:relSizeAnchor>${at("from", 0.05, 0.05)}${at("to", 0.25, 0.6)}<cdr:sp><cdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></cdr:spPr><cdr:txBody><a:p><a:r><a:rPr sz="1200"><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r></a:p></cdr:txBody></cdr:sp></cdr:relSizeAnchor></c:userShapes>`;
  await openSlide(p, slide.tree, {
    ...slide.files,
    "ppt/charts/_rels/chart1.xml.rels":
      '<Relationships><Relationship Id="rId7" Type="x/chartUserShapes" Target="../drawings/drawing1.xml"/></Relationships>',
    "ppt/drawings/drawing1.xml": shape,
  });
  const canvas = p.locator(".viewport canvas").first();
  // The painted words reach over many rows, not one line across the chart.
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
        let top = c.height;
        let bottom = 0;
        for (let i = 0; i < (data?.length ?? 0); i += 4) {
          if ((data?.[i] ?? 0) > 200 && (data?.[i + 1] ?? 255) < 90 && (data?.[i + 2] ?? 0) > 200) {
            const y = Math.floor(i / 4 / c.width);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
        return (bottom - top) / c.height;
      }),
    )
    .toBeGreaterThan(0.15);
  await captureSlide(p, info, 3736);
});
