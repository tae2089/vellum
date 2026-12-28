import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2921 keeps the bar and shows a notice when the radar plot is omitted", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:radarChart>${chartSeries([12, 8], "00DD00")}</c:radarChart><c:barChart>${chartSeries([5, 10])}</c:barChart>`,
    500,
    300,
    "<c:legend/>",
  );
  const [notice, bar] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const measure = (
      x: number,
      y: number,
      w: number,
      h: number,
      check: (r: number, g: number, b: number) => boolean,
    ) =>
      ctx
        .getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s))
        .data.filter((v, i, d) => i % 4 === 0 && check(v, d[i + 1] ?? 255, d[i + 2] ?? 255)).length;
    return [
      measure(140, 41, 300, 19, (r, g, b) => r >= 100 && r < 180 && g < 90 && b < 60),
      measure(78, 80, 400, 220, (r, g, b) => r > 225 && g < 100 && b > 90 && b < 160),
    ];
  });
  expect(notice).toBeGreaterThan(20);
  expect(bar).toBeGreaterThan(100);
  await captureSlide(page, info, 2921);
});
