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

test("#4095 distinguishes tiny signed General ticks after applying display units", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    const labels = new Set<string>();
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      labels.add(text);
      return original.call(this, text, x, y, maxWidth);
    };
    Object.assign(window, { tinyTickLabels: labels });
  });
  await openChart(
    page,
    `<c:barChart>${chartSeries([-0.0001, 0.0002], "2C70CC")}</c:barChart>
    <c:valAx><c:scaling><c:min val="-0.0001"/><c:max val="0.0002"/></c:scaling>
    <c:majorGridlines/><c:majorUnit val="0.0001"/><c:dispUnits><c:builtInUnit val="thousands"/></c:dispUnits></c:valAx>`,
    590,
    330,
  );
  await expect
    .poll(() =>
      page.evaluate(() => [
        ...(window as unknown as { tinyTickLabels: Set<string> }).tinyTickLabels,
      ]),
    )
    .toEqual(expect.arrayContaining(["-1e-7", "0", "1e-7", "2e-7"]));
});
