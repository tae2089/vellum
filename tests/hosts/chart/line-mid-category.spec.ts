import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2581 line starts at the value axis and ends at the opposite plot edge", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([1, 2, 4, 3])}</c:lineChart><c:valAx><c:crossBetween val="midCat"/></c:valAx>`,
  );
  const ends = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let min = c.width;
    let max = 0;
    for (let j = 0; j < data.length; j += 4) {
      if (data[j] !== 255 || (data[j + 1] ?? 255) > 170 || (data[j + 2] ?? 255) > 225) continue;
      const x = (j / 4) % c.width;
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
    return [(min * 720) / c.width, (max * 720) / c.width];
  });
  expect(ends[0]).toBeLessThan(79);
  expect(ends[1]).toBeGreaterThan(522);
  await captureSlide(page, info, 2581);
});
