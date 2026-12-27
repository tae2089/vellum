import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2910 paints both overlapping series in the same category slot", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${chartSeries([5, 5, 5, 5])}${chartSeries([2, 2, 2, 2], "0080FF")}<c:overlap val="100"/></c:barChart>`,
  );
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const scale = c.width / 720;
    const row = (y: number) => ctx.getImageData(0, Math.round(y * scale), c.width, 1).data;
    const find = (data: Uint8ClampedArray, r: number, b: number) => {
      const xs: number[] = [];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === r && data[i + 2] === b) xs.push(i / 4);
      }
      return xs;
    };
    return { tall: find(row(130), 255, 128), short: find(row(270), 0, 255) };
  });
  expect(colors.tall.length).toBeGreaterThan(30);
  expect(colors.short).toEqual(colors.tall);
  await captureSlide(page, info, 2910);
});
