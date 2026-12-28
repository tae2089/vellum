import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { barChart, chartSlide, chartXml, series } from "./chart-deck";

test("PPTX chart shows its data table under the plot #3391", async ({ page: p }, info) => {
  const table =
    '<c:dTable><c:showHorzBorder val="1"/><c:showVertBorder val="1"/><c:showOutline val="1"/><c:showKeys val="1"/></c:dTable>';
  const months = ["Jan", "Feb", "Mar"];
  const plot =
    barChart(series(0, "North", months, [8, 14, 11]) + series(1, "South", months, [6, 9, 16])) +
    table;
  const slide = chartSlide(chartXml(plot));
  await openSlide(p, slide.tree, slide.files);
  await captureSlide(p, info, 3391);
  // The series keys of the table are the only colored marks left of the plot near the bottom.
  const keys = await p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const top = Math.floor(c.height * 0.7);
      const width = Math.floor(c.width * 0.1);
      const data = c.getContext("2d")?.getImageData(0, top, width, c.height - top).data;
      let count = 0;
      for (let i = 0; i < (data?.length ?? 0); i += 4) {
        const [r, g, b] = [data?.[i] ?? 0, data?.[i + 1] ?? 0, data?.[i + 2] ?? 0];
        if (r < 90 && Math.max(g, b) > 150) count += 1;
      }
      return count;
    });
  expect(keys).toBeGreaterThan(20);
});
