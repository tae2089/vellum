import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2715 leaves an ink-free gutter between a vertical title and currency ticks", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([1000, 3000, 2000])}</c:barChart>
    <c:valAx><c:scaling><c:min val="0"/><c:max val="3000"/></c:scaling><c:numFmt formatCode='#,##0&quot; WON PER YEAR&quot;'/><c:title><a:t>Annual Revenue</a:t></c:title></c:valAx>`,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const scale = c.width / 720;
    const dark = (x: number, w: number) => {
      const data = ctx.getImageData(
        Math.ceil(x * scale),
        Math.ceil(175 * scale),
        Math.floor(w * scale),
        Math.ceil(16 * scale),
      ).data;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 255) < 140) count++;
      return count;
    };
    return { title: dark(43, 14), gap: dark(57, 6), ticks: dark(65, 80) };
  });
  expect(marks.title).toBeGreaterThan(4);
  expect(marks.ticks).toBeGreaterThan(15);
  expect(marks.gap).toBeLessThan(4);
  await captureSlide(page, info, 2715);
});
