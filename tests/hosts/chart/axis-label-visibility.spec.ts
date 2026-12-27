import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2911 hides category text without removing the chart axes", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([4, 1, 3, 5])}</c:barChart><c:catAx><c:tickLblPos val="none"/></c:catAx>`,
  );
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    // The chart is at (40,40), 500 × 300, on a 720 × 405 slide.
    const scale = c.width / 720;
    const pixels = (x: number, y: number, w: number, h: number) =>
      ctx.getImageData(
        Math.floor(x * scale),
        Math.floor(y * scale),
        Math.ceil(w * scale),
        Math.ceil(h * scale),
      ).data;
    const count = (data: Uint8ClampedArray, isMatch: (r: number, b: number) => boolean) => {
      let total = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (isMatch(data[i] ?? 0, data[i + 2] ?? 0)) total++;
      }
      return total;
    };
    return {
      categoryInk: count(pixels(87, 320, 435, 18), (r) => r < 170),
      axisInk: count(pixels(83, 313, 440, 6), (r, b) => r < 248 && b > r),
      barInk: count(pixels(85, 60, 440, 250), (r, b) => r === 255 && b === 128),
    };
  });
  expect(counts.axisInk).toBeGreaterThan(20);
  expect(counts.barInk).toBeGreaterThan(20);
  expect(counts.categoryInk).toBe(0);
  await captureSlide(page, info, 2911);
});
