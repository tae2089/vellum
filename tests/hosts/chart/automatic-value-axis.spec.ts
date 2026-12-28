import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2516 automatic line and stacked columns have headroom and regular grid lines", async ({
  page,
}, info) => {
  const plots = [
    `<c:lineChart>${chartSeries([1, 4, 3])}</c:lineChart>`,
    `<c:barChart><c:grouping val="stacked"/>${chartSeries([1, 4, 3])}${chartSeries([1, 4, 3], "FF4020")}</c:barChart>`,
  ];
  for (const plot of plots) {
    const canvas = await openChart(page, `${plot}<c:valAx><c:majorGridlines/></c:valAx>`);
    const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Missing chart canvas context");
      const s = c.width / 720;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let peak = c.height;
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] !== 255 || (data[i + 1] ?? 255) > 80) continue;
        peak = Math.min(peak, Math.floor(i / 4 / c.width));
        ink++;
      }
      const gutter = ctx.getImageData(
        Math.round(80 * s),
        Math.round(70 * s),
        1,
        Math.round(229 * s),
      ).data;
      const grid = gutter.filter((value, index) => index % 4 === 0 && value < 248).length;
      return { peak: peak / s, ink, grid };
    });
    expect(marks.ink).toBeGreaterThan(70);
    expect(marks.peak).toBeGreaterThan(75);
    expect(marks.grid).toBeGreaterThan(3);
  }
  await captureSlide(page, info, 2516);
});
