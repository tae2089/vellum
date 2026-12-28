import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2578 Office style 3 uses two shades of the same accent", async ({ page }, info) => {
  const noFillSpec = chartSeries([5, 5]).replace(/<c:spPr>.*?<\/c:spPr>/, "");
  const canvas = await openChart(
    page,
    `<c:barChart>${noFillSpec}${noFillSpec}</c:barChart>`,
    500,
    300,
    "",
    '<c:style val="3"/>',
  );
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [136, 216].map((x) =>
      Array.from(ctx.getImageData(Math.round(x * s), Math.round(130 * s), 1, 1).data.slice(0, 3)),
    );
  });
  expect(colors[0]).not.toEqual(colors[1]);
  for (const [r = 0, g = 0, b = 0] of colors) expect(b).toBeGreaterThan(Math.max(r, g));
  await captureSlide(page, info, 2578);
});
