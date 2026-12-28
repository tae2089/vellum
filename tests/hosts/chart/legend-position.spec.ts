import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2461 right-side Office legend sits beside the plot", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([3, 5])}${chartSeries([4, 2], "0080FF")}</c:barChart>`,
    500,
    300,
    '<c:legend><c:legendPos val="r"/></c:legend>',
  );
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const counts = (x: number, y: number, w: number, h: number) =>
      ctx
        .getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s))
        .data.filter(
          (r, i, data) =>
            i % 4 === 0 && r < 155 && (data[i + 1] ?? 255) < 150 && (data[i + 2] ?? 255) < 175,
        ).length;
    return { right: counts(445, 138, 89, 106), old: counts(251, 323, 79, 12) };
  });
  expect(ink.right).toBeGreaterThan(10);
  expect(ink.old).toBeLessThan(6);
  await captureSlide(page, info, 2461);
});
