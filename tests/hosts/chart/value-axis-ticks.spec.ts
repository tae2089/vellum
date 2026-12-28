import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2516 shows major gridlines, a zero baseline and headroom above the tallest column", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([-1350, 2500, 1500, -1000])}</c:barChart>
    <c:valAx><c:majorGridlines/><c:majorUnit val="1000"/><c:dispUnits><c:builtInUnit val="thousands"/></c:dispUnits></c:valAx>`,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const strip = ctx.getImageData(
      Math.round(80 * s),
      Math.round(80 * s),
      1,
      Math.floor(230 * s),
    ).data;
    let gridInk = 0;
    for (let i = 0; i < strip.length; i += 4) if ((strip[i] ?? 255) < 248) gridInk++;
    const cap = ctx.getImageData(
      Math.floor(190 * s),
      Math.floor(53 * s),
      Math.floor(300 * s),
      Math.floor(17 * s),
    ).data;
    let barsAtTop = 0;
    for (let i = 0; i < cap.length; i += 4)
      if (cap[i] === 255 && (cap[i + 1] ?? 255) < 80 && (cap[i + 2] ?? 255) < 155) barsAtTop++;
    return { gridInk, barsAtTop };
  });
  expect(marks.gridInk).toBeGreaterThan(4);
  expect(marks.barsAtTop).toBe(0);
  await captureSlide(page, info, 2516);
});
