import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { chartSlide, chartXml, lineChart, series } from "./chart-deck";

test("PPTX chart draws its saved trendline #3389", async ({ page: p }, info) => {
  const trend =
    '<c:trendline><c:spPr><a:ln w="50800"><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></a:ln></c:spPr><c:trendlineType val="linear"/></c:trendline>';
  const chart = chartXml(
    lineChart(series(0, "Sales", ["a", "b", "c", "d", "e"], [2, 9, 4, 12, 8], trend)),
  );
  const slide = chartSlide(chart);
  const canvas = await openSlide(p, slide.tree, slide.files);
  const magenta = () =>
    canvas.evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
      let count = 0;
      for (let i = 0; i < (data?.length ?? 0); i += 4) {
        if ((data?.[i] ?? 0) > 200 && (data?.[i + 1] ?? 255) < 80 && (data?.[i + 2] ?? 0) > 200) {
          count += 1;
        }
      }
      return count;
    });
  await expect.poll(magenta).toBeGreaterThan(400);
  await captureSlide(p, info, 3389);
});
