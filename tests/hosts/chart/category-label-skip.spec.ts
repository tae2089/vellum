import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2573 leaves every other category label slot blank", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([1, 2, 3, 4])}</c:barChart><c:catAx><c:tickLblSkip val="2"/></c:catAx>`,
  );
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [132, 244, 357, 469].map((x) => {
      const data = ctx.getImageData(
        Math.ceil((x - 37) * s),
        Math.ceil(318 * s),
        Math.floor(74 * s),
        Math.floor(18 * s),
      ).data;
      let text = 0;
      for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 255) < 180) text++;
      return text;
    });
  });
  expect(counts[0]).toBeGreaterThan(8);
  expect(counts[2]).toBeGreaterThan(8);
  expect(counts[1]).toBeLessThan(4);
  expect(counts[3]).toBeLessThan(4);
  await captureSlide(page, info, 2573);
});
