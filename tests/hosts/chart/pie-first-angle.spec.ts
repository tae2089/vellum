import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2550 rotates the 90 degree first slice into the lower-right quadrant", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:pieChart>${chartSeries([1, 3])}<c:firstSliceAng val="90"/></c:pieChart>`,
  );
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [130, 238].map((y) =>
      Array.from(ctx.getImageData(Math.round(343 * s), Math.round(y * s), 1, 1).data.slice(0, 3)),
    );
  });
  expect(colors).toEqual([
    [16, 185, 129],
    [37, 99, 235],
  ]);
  await captureSlide(page, info, 2550);
});
