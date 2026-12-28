import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2520 thick dashed Office line leaves repeated gaps between points", async ({
  page,
}, info) => {
  const series = chartSeries([2, 2, 2])
    .replace(
      /<c:spPr>.*?<\/c:spPr>/,
      '<c:spPr><a:ln w="50800"><a:solidFill><a:srgbClr val="FF0080"/></a:solidFill><a:prstDash val="sysDash"/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>',
    )
    .replace("</c:ser>", '<c:smooth val="1"/></c:ser>');
  const canvas = await openChart(
    page,
    `<c:lineChart>${series}</c:lineChart><c:valAx><c:scaling><c:min val="0"/><c:max val="4"/></c:scaling></c:valAx>`,
  );
  const { gapCount, tallest } = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const w = Math.round(125 * s);
    const image = ctx.getImageData(Math.round(168 * s), Math.round(178 * s), w, Math.round(11 * s));
    const ink = Array.from({ length: w }, (_, x) => {
      let count = 0;
      for (let y = 0; y < image.height; y++)
        if ((image.data[(y * w + x) * 4 + 1] ?? 255) < 90) count++;
      return count;
    });
    return { gapCount: ink.filter((v) => v === 0).length, tallest: Math.max(...ink) / s };
  });
  expect(tallest).toBeGreaterThan(2.5);
  expect(gapCount).toBeGreaterThan(8);
  await captureSlide(page, info, 2520);
});
