import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2912 uses the single series title in the chart heading", async ({ page }, info) => {
  const series = chartSeries([2, 5, 4]).replace(
    "<c:ser>",
    "<c:ser><c:tx><c:v>Annual Revenue</c:v></c:tx>",
  );
  const canvas = await openChart(
    page,
    `<c:barChart>${series}</c:barChart>`,
    500,
    300,
    '<c:title><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>',
  );
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return ctx
      .getImageData(
        Math.round(197 * s),
        Math.round(42 * s),
        Math.round(186 * s),
        Math.round(18 * s),
      )
      .data.filter(
        (r, i, d) => i % 4 === 0 && r < 145 && (d[i + 1] ?? 255) < 145 && (d[i + 2] ?? 255) < 145,
      ).length;
  });
  expect(ink).toBeGreaterThan(30);
  await captureSlide(page, info, 2912);
});
