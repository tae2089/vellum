import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2705 displays ordinal category labels for a values-only chart", async ({ page }, info) => {
  const series = chartSeries([2, 3, 5, 4]).replace(/<c:cat>.*?<\/c:cat>/, "");
  const canvas = await openChart(page, `<c:barChart>${series}</c:barChart>`);
  const density = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [132, 245, 357, 470].map(
      (x) =>
        ctx
          .getImageData(
            Math.round((x - 8) * s),
            Math.round(319 * s),
            Math.round(16 * s),
            Math.round(13 * s),
          )
          .data.filter((r, i) => i % 4 === 0 && r < 160).length,
    );
  });
  for (const ink of density) expect(ink).toBeGreaterThan(5);
  await captureSlide(page, info, 2705);
});
