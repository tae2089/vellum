import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2914 negative pie point has a visible slice of the expected proportion", async ({
  page,
}, info) => {
  const canvas = await openChart(page, `<c:pieChart>${chartSeries([4, -2, 3, 5])}</c:pieChart>`);
  const ratio = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let green = 0;
    let fill = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 255;
      const g = data[i + 1] ?? 255;
      const b = data[i + 2] ?? 255;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 100) fill++;
      if (r === 16 && g === 185 && b === 129) green++;
    }
    return green / Math.max(1, fill);
  });
  expect(ratio).toBeGreaterThan(0.12);
  expect(ratio).toBeLessThan(0.165);
  await captureSlide(page, info, 2914);
});
