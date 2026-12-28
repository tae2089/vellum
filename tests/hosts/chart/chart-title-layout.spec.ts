import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2523 a wrapped chart heading and its next paragraph fit above the plot", async ({
  page,
}, info) => {
  const title =
    "<c:title><c:tx><c:rich><a:p><a:r><a:t>Revenue for all branches across the entire financial reporting year</a:t></a:r></a:p><a:p><a:r><a:t>(thousands)</a:t></a:r></a:p></c:rich></c:tx></c:title>";
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([2, 5, 4])}</c:barChart>`,
    250,
    180,
    title,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const ink = (x: number, y: number, w: number, h: number) =>
      ctx
        .getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s))
        .data.filter(
          (r, i, d) => i % 4 === 0 && r < 145 && (d[i + 1] ?? 255) < 145 && (d[i + 2] ?? 255) < 145,
        ).length;
    return { outside: ink(0, 42, 38, 52), third: ink(100, 77, 125, 20) };
  });
  expect(marks.outside).toBeLessThan(4);
  expect(marks.third).toBeGreaterThan(10);
  await captureSlide(page, info, 2523);
});
