import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2717 renders the most negative label inside the bar rather than over the category", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart><c:barDir val="bar"/><c:dLbls><c:showVal val="1"/><c:dLblPos val="outEnd"/></c:dLbls>${chartSeries([4, -2, 3, -5])}</c:barChart>`,
  );
  const lightInside = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const data = ctx.getImageData(
      Math.ceil(94 * s),
      Math.ceil(78 * s),
      Math.floor(19 * s),
      Math.floor(15 * s),
    ).data;
    let light = 0;
    for (let i = 0; i < data.length; i += 4)
      if ((data[i + 1] ?? 0) > 140 && (data[i] ?? 0) > 220) light++;
    return light;
  });
  expect(lightInside).toBeGreaterThan(4);
  await captureSlide(page, info, 2717);
});
