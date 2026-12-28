import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2905 inverted negative bars use white fill and retain a visible edge", async ({
  page,
}, info) => {
  const series = chartSeries([4, -2, 3, -5]).replace(
    "<c:ser>",
    '<c:ser><c:invertIfNegative val="1"/>',
  );
  const canvas = await openChart(
    page,
    `<c:barChart>${series}</c:barChart><c:valAx><c:scaling><c:min val="-5"/><c:max val="5"/></c:scaling></c:valAx>`,
  );
  const pixels = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const read = (x: number, y: number, w = 1, h = 1) =>
      ctx.getImageData(Math.round(x * s), Math.round(y * s), w, h).data;
    const edge = read(202, 205, Math.ceil(5 * s), Math.ceil(19 * s));
    return {
      positive: Array.from(read(133, 159).slice(0, 3)),
      negative: Array.from(read(244, 208).slice(0, 3)),
      border: edge.filter((r, i, d) => i % 4 === 0 && r > 230 && (d[i + 1] ?? 255) < 200).length,
    };
  });
  expect(pixels.positive).toEqual([255, 0, 128]);
  expect(pixels.negative).toEqual([255, 255, 255]);
  expect(pixels.border).toBeGreaterThan(8);
  await captureSlide(page, info, 2905);
});
