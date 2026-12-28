import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2514 leaves the nondeleted legend swatch and both plotted series", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([3, 4])}${chartSeries([2, 1], "0080FF")}</c:barChart>`,
    500,
    300,
    '<c:legend><c:legendEntry><c:idx val="1"/><c:delete val="1"/></c:legendEntry></c:legend>',
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const count = (y: number, h: number) => {
      const data = ctx.getImageData(
        Math.round(83 * s),
        Math.round(y * s),
        Math.round(425 * s),
        Math.round(h * s),
      ).data;
      let pink = 0;
      let blue = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 255 && data[i + 1] === 0) pink++;
        if (data[i] === 0 && data[i + 1] === 128) blue++;
      }
      return { pink, blue };
    };
    return { legend: count(324, 13), plot: count(81, 207) };
  });
  expect(marks.legend.pink).toBeGreaterThan(15);
  expect(marks.legend.blue).toBe(0);
  expect(marks.plot.blue).toBeGreaterThan(100);
  await captureSlide(page, info, 2514);
});
