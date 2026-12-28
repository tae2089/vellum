import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

for (const lineFirst of [false, true]) {
  test(`#2921 retains both series with ${lineFirst ? "line" : "bar"} plot first`, async ({
    page,
  }, info) => {
    const bar = `<c:barChart><c:barDir val="bar"/>${chartSeries([2, 4])}</c:barChart>`;
    const line = `<c:lineChart>${chartSeries([30, 60], "008844")}</c:lineChart>`;
    const canvas = await openChart(page, lineFirst ? line + bar : bar + line);
    const { bars, green } = await canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Missing chart canvas context");
      const s = c.width / 720;
      const image = ctx.getImageData(
        Math.round(85 * s),
        Math.round(50 * s),
        Math.round(410 * s),
        Math.round(265 * s),
      );
      const isBar = (r: number, g: number, b: number) => r > 225 && g < 90 && b > 90 && b < 155;
      const isLine = (r: number, g: number, b: number) => r < 70 && g > 105 && g < 180 && b < 110;
      const bars = [];
      let green = 0;
      for (let y = 0; y < image.height; y++) {
        let red = 0;
        for (let x = 0; x < image.width; x++) {
          const i = 4 * (y * image.width + x);
          const [r, g, b] = [
            image.data[i] ?? 255,
            image.data[i + 1] ?? 255,
            image.data[i + 2] ?? 255,
          ];
          if (isBar(r, g, b)) red++;
          if (isLine(r, g, b)) green++;
        }
        bars.push(red / s);
      }
      return { bars: Math.max(...bars), green };
    });
    expect(bars).toBeGreaterThan(320);
    expect(green).toBeGreaterThan(50);
    if (lineFirst) await captureSlide(page, info, 2921);
  });
}
