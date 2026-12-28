import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2906 a chart title linked to a cell appears above the plotted data", async ({
  page,
}, info) => {
  const title =
    '<c:title><c:tx><c:strRef><c:f>Sales!$B$2</c:f><c:strCache><c:pt idx="0"><c:v>Cached revenue title</c:v></c:pt></c:strCache></c:strRef></c:tx></c:title>';
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([3, 5, 4])}</c:barChart>`,
    500,
    300,
    title,
  );
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return ctx
      .getImageData(
        Math.round(196 * s),
        Math.round(42 * s),
        Math.round(185 * s),
        Math.round(17 * s),
      )
      .data.filter(
        (r, i, d) => i % 4 === 0 && r < 140 && (d[i + 1] ?? 255) < 140 && (d[i + 2] ?? 255) < 140,
      ).length;
  });
  expect(ink).toBeGreaterThan(30);
  await captureSlide(page, info, 2906);
});
