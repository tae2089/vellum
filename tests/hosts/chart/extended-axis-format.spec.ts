import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2918 renders a clock-shaped elapsed-time value scale", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([0.5, 0.75, 1])}</c:barChart>
    <c:valAx><c:scaling><c:min val="0"/><c:max val="1"/></c:scaling><c:numFmt formatCode="[h]:mm"/></c:valAx>`,
  );
  const ticks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const w = Math.round(33 * s);
    return [49, 177, 308].map((y) => {
      const data = ctx.getImageData(
        Math.round(42 * s),
        Math.round(y * s),
        w,
        Math.round(13 * s),
      ).data;
      const cols = new Set<number>();
      for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 255) < 165) cols.add((i / 4) % w);
      return cols.size / s;
    });
  });
  for (const width of ticks) expect(width).toBeGreaterThan(12);
  await captureSlide(page, info, 2918);
});
