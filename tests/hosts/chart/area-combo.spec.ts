import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3387 paints filled area behind ordinary columns", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:areaChart>${chartSeries([5, 8, 5], "00A854")}</c:areaChart><c:barChart>${chartSeries([2, 4, 2])}</c:barChart>`,
    500,
    300,
    "<c:legend/>",
  );
  const [green, pink] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const pixels = ctx.getImageData(
      Math.round(100 * s),
      Math.round(80 * s),
      Math.round(350 * s),
      Math.round(190 * s),
    ).data;
    const count = (color: (r: number, g: number, b: number) => boolean) =>
      pixels.filter((v, i) => i % 4 === 0 && color(v, pixels[i + 1] ?? 255, pixels[i + 2] ?? 255))
        .length;
    return [
      count((r, g, b) => r < 45 && g > 130 && b < 120),
      count((r, g, b) => r > 225 && g < 85 && b > 85 && b < 160),
    ];
  });
  expect(green).toBeGreaterThan(3000);
  expect(pink).toBeGreaterThan(3000);
  await captureSlide(page, info, 3387);
});
