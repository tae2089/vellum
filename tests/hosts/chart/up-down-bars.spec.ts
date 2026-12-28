import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

const upDown =
  '<c:upDownBars><c:gapWidth val="150"/><c:upBars><c:spPr><a:solidFill><a:srgbClr val="00AA55"/></a:solidFill></c:spPr></c:upBars><c:downBars><c:spPr><a:solidFill><a:srgbClr val="DD4400"/></a:solidFill></c:spPr></c:downBars></c:upDownBars>';

test("#3390 line chart shows differently colored up and down ranges", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([1, 5], "0056BC")}${chartSeries([4, 2], "A33587")}${upDown}</c:lineChart>`,
  );
  const [up, down] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const frame = ctx.getImageData(
      Math.round(80 * s),
      Math.round(70 * s),
      Math.round(440 * s),
      Math.round(215 * s),
    ).data;
    const count = (r: number, g: number, b: number) =>
      frame.filter(
        (v, i) =>
          i % 4 === 0 &&
          Math.abs(v - r) < 15 &&
          Math.abs((frame[i + 1] ?? 255) - g) < 15 &&
          Math.abs((frame[i + 2] ?? 255) - b) < 15,
      ).length;
    return [count(0, 170, 85), count(221, 68, 0)];
  });
  expect(up).toBeGreaterThan(1000);
  expect(down).toBeGreaterThan(1000);
  await captureSlide(page, info, 3390);
});
