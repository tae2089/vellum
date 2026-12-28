import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2904 each varied bar color is also represented by a legend swatch", async ({
  page,
}, info) => {
  const series = chartSeries([5, 5, 5, 5]).replace(/<c:spPr>.*?<\/c:spPr>/, "");
  const canvas = await openChart(
    page,
    `<c:barChart><c:varyColors val="1"/>${series}</c:barChart>`,
    500,
    300,
    "<c:legend/>",
  );
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const bars = [132, 244, 357, 470].map((x) =>
      Array.from(
        ctx.getImageData(Math.round(x * s), Math.round(140 * s), 1, 1).data.slice(0, 3),
      ).join(","),
    );
    const data = ctx.getImageData(
      Math.round(90 * s),
      Math.round(326 * s),
      Math.round(405 * s),
      Math.round(9 * s),
    ).data;
    const swatches = new Set<string>();
    for (let i = 0; i < data.length; i += 4)
      swatches.add(Array.from(data.slice(i, i + 3)).join(","));
    return { variety: new Set(bars).size, matching: bars.every((color) => swatches.has(color)) };
  });
  expect(colors).toEqual({ variety: 4, matching: true });
  await captureSlide(page, info, 2904);
});
