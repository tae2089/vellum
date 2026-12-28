import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2518 shows a chart notice without borrowing the trendline color", async ({ page }, info) => {
  const series = chartSeries([2, 4])
    .replace(/<c:spPr>.*?<\/c:spPr>/, "")
    .replace(
      "</c:ser>",
      '<c:trendline><c:spPr><a:ln><a:solidFill><a:srgbClr val="FF3300"/></a:solidFill></a:ln></c:spPr></c:trendline></c:ser>',
    );
  const canvas = await openChart(
    page,
    `<c:lineChart>${series}<c:upDownBars/></c:lineChart><c:dTable/>`,
  );
  const [notice, wrongColor] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const scan = (y: number, h: number, check: (r: number, g: number, b: number) => boolean) =>
      ctx
        .getImageData(Math.round(40 * s), Math.round(y * s), Math.round(500 * s), Math.round(h * s))
        .data.filter((r, i, d) => i % 4 === 0 && check(r, d[i + 1] ?? 255, d[i + 2] ?? 255)).length;
    return [
      scan(41, 16, (r, g, b) => r >= 100 && r < 180 && g < 90 && b < 60),
      scan(57, 245, (r, g, b) => r > 225 && g < 95 && b < 60),
    ];
  });
  expect(notice).toBeGreaterThan(20);
  expect(wrongColor).toBe(0);
  await captureSlide(page, info, 2518);
});
