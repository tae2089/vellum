import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2513 bars remain visible with an unsupported error-bar accessory", async ({
  page,
}, info) => {
  const series = chartSeries([5, 8]).replace(
    "<c:val>",
    '<c:errBars><c:errDir val="x"/><c:errValType val="fixedVal"/><c:val val="1"/></c:errBars><c:val>',
  );
  const canvas = await openChart(page, `<c:barChart>${series}</c:barChart>`);
  const [notice, bars] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const scan = (y: number, h: number, check: (r: number, g: number, b: number) => boolean) =>
      ctx
        .getImageData(Math.round(40 * s), Math.round(y * s), Math.round(500 * s), Math.round(h * s))
        .data.filter((r, i, d) => i % 4 === 0 && check(r, d[i + 1] ?? 255, d[i + 2] ?? 255)).length;
    return [
      scan(41, 16, (r, g, b) => r >= 100 && r < 180 && g < 90 && b < 60),
      scan(70, 218, (r, g, b) => r > 225 && g < 90 && b > 90 && b < 155),
    ];
  });
  expect(bars).toBeGreaterThan(100);
  expect(notice).toBeGreaterThan(20);
  await captureSlide(page, info, 2513);
});
