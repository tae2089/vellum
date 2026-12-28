import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2915 draws the first horizontal category and series at the bottom by default", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart><c:barDir val="bar"/><c:grouping val="clustered"/>${chartSeries([5, 3, 2, 1])}${chartSeries([3, 2, 1, 0.5], "0080FF")}<c:overlap val="50"/></c:barChart><c:catAx><c:scaling><c:orientation val="minMax"/></c:scaling></c:catAx>`,
  );
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const scale = c.width / 720;
    const read = (x: number, y: number) =>
      Array.from(
        ctx.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3),
      );
    return {
      topFar: read(390, 84),
      bottomFar: read(390, 300),
      upperSeries: read(130, 266),
      overlap: read(130, 282),
      lowerSeries: read(130, 300),
    };
  });
  const magenta = [255, 0, 128];
  const blue = [0, 128, 255];
  expect(colors.topFar).not.toEqual(magenta);
  expect(colors.upperSeries).toEqual(blue);
  expect(colors.overlap).toEqual(blue);
  expect(colors.lowerSeries).toEqual(magenta);
  expect(colors.bottomFar).toEqual(magenta);
  await captureSlide(page, info, 2915);
});
