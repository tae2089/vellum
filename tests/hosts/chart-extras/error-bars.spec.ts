import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { barChart, chartSlide, chartXml, series } from "./chart-deck";

test("PPTX chart draws its saved error bars #3392", async ({ page: p }, info) => {
  const bars =
    '<c:errBars><c:errDir val="y"/><c:errBarType val="both"/><c:errValType val="fixedVal"/><c:val val="3"/><c:spPr><a:ln w="38100"><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></a:ln></c:spPr></c:errBars>';
  const slide = chartSlide(
    chartXml(barChart(series(0, "Sales", ["a", "b", "c"], [8, 14, 11], bars))),
  );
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
  await expect.poll(magenta).toBeGreaterThan(200);
  // The bars stand on the column tips, so none reaches the bottom quarter of the slide.
  const low = await canvas.evaluate((c: HTMLCanvasElement) => {
    const top = Math.floor(c.height * 0.75);
    const data = c.getContext("2d")?.getImageData(0, top, c.width, c.height - top).data;
    let count = 0;
    for (let i = 0; i < (data?.length ?? 0); i += 4) {
      if ((data?.[i] ?? 0) > 200 && (data?.[i + 1] ?? 255) < 80 && (data?.[i + 2] ?? 0) > 200) {
        count += 1;
      }
    }
    return count;
  });
  expect(low).toBe(0);
  await captureSlide(p, info, 3392);
});
