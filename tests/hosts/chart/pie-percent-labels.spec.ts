import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2459 percentage-only pie labels appear in both slices", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:pieChart>${chartSeries([2, 6])}<c:dLbls><c:showPercent val="1"/></c:dLbls></c:pieChart>`,
  );
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [
      [330, 116],
      [218, 230],
    ].map(
      ([x = 0, y = 0]) =>
        ctx
          .getImageData(
            Math.round(x * s),
            Math.round(y * s),
            Math.round(38 * s),
            Math.round(28 * s),
          )
          .data.filter(
            (r, i, d) => i % 4 === 0 && r > 180 && (d[i + 1] ?? 0) > 200 && (d[i + 2] ?? 0) > 200,
          ).length,
    );
  });
  expect(ink[0]).toBeGreaterThan(15);
  expect(ink[1]).toBeGreaterThan(15);
  await captureSlide(page, info, 2459);
});
