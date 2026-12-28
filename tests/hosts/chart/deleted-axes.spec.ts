import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2530 draws data without the deleted axes or their tick labels", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([1, 3, 2])}</c:barChart>
    <c:catAx><c:delete val="1"/></c:catAx><c:valAx><c:delete val="true"/></c:valAx>`,
  );
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const scale = c.width / 720;
    const data = ctx.getImageData(
      Math.ceil(42 * scale),
      Math.ceil(42 * scale),
      Math.floor(496 * scale),
      Math.floor(296 * scale),
    ).data;
    let axis = 0;
    let bars = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i] ?? 255, data[i + 1] ?? 255, data[i + 2] ?? 255];
      if (r < 247 && b > r) axis++;
      if (r === 255 && g === 0 && b === 128) bars++;
    }
    return { axis, bars };
  });
  expect(ink.bars).toBeGreaterThan(150);
  expect(ink.axis).toBeLessThan(8);
  await captureSlide(page, info, 2530);
});
