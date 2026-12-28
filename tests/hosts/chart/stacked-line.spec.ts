import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2517 the second line rises to the cumulative total", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:lineChart><c:grouping val="stacked"/>${chartSeries([2, 3, 4])}${chartSeries([1, 2, 3], "0080FF")}</c:lineChart><c:valAx><c:scaling><c:min val="0"/><c:max val="9"/></c:scaling></c:valAx>`,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const data = ctx.getImageData(
      Math.round(446 * s),
      Math.round(104 * s),
      Math.round(10 * s),
      Math.round(13 * s),
    ).data;
    return data.filter(
      (r, i, d) => i % 4 === 0 && r < 90 && (d[i + 1] ?? 255) < 185 && (d[i + 2] ?? 0) > 220,
    ).length;
  });
  expect(marks).toBeGreaterThan(7);
  await captureSlide(page, info, 2517);
});
