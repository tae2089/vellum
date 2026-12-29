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
    // Columns with ink in the band of the middle tick, from the chart's edge to its axis. The first
    // blank run after the title is the gutter, wherever the font puts it.
    const [left, width] = [Math.ceil(43 * scale), Math.floor(102 * scale)];
    const height = Math.ceil(16 * scale);
    const { data } = ctx.getImageData(left, Math.ceil(175 * scale), width, height);
    const inked = Array.from({ length: width }, (_, x) =>
      Array.from({ length: height }, (_, y) => data[(y * width + x) * 4] ?? 255).some(
        (red) => red < 170,
      ),
    );
    const title = inked.indexOf(true);
    let end = title;
    while (inked.slice(end, end + Math.ceil(3 * scale)).includes(true)) end++;
    const ticks = inked.indexOf(true, end);
    return {
      title: (end - title) / scale,
      gap: (ticks - end) / scale,
      ticks: inked.slice(ticks).filter(Boolean).length / scale,
    };
  });
  expect(marks.title).toBeGreaterThan(4);
  expect(marks.title).toBeLessThan(16);
  expect(marks.gap).toBeGreaterThan(4);
  expect(marks.ticks).toBeGreaterThan(15);
  await captureSlide(page, info, 2715);
});
