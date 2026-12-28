import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2528 large ticks do not leak outside a narrow chart with long categories and a legend", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([2000000000, 700000000], undefined, ["Northern exceptionally long name", "Southern exceptionally long name"])}</c:barChart><c:valAx><c:numFmt formatCode="#,##0"/></c:valAx>`,
    205,
    145,
    "<c:legend/>",
  );
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const count = (x: number, y: number, w: number, h: number) =>
      ctx
        .getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s))
        .data.filter((r, i) => i % 4 === 0 && r < 160).length;
    return {
      outside: count(5, 42, 33, 135),
      ticks: count(43, 48, 65, 70),
      legend: count(102, 172, 80, 10),
    };
  });
  expect(ink.outside).toBeLessThan(4);
  expect(ink.ticks).toBeGreaterThan(14);
  expect(ink.legend).toBeGreaterThan(4);
  await captureSlide(page, info, 2528);
});
