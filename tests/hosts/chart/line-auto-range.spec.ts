import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2920 shows changes between close positive values on an automatic line axis", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([1001, 1003, 1002, 1005])}</c:lineChart>`,
  );
  const variation = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
    let top = c.height;
    let bottom = -1;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] !== 255 || (pixels[i + 1] ?? 255) > 190 || (pixels[i + 2] ?? 255) > 225)
        continue;
      const y = Math.floor(i / 4 / c.width);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return (bottom - top) / c.height;
  });
  expect(variation).toBeGreaterThan(0.25);
  await captureSlide(page, info, 2920);
});
