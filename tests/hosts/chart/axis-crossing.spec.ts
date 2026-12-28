import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2907 draws columns around an interior horizontal axis and value labels on the right", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([4, 1, 3, 5])}</c:barChart><c:catAx><c:crossesAt val="2"/></c:catAx><c:valAx><c:scaling><c:min val="0"/><c:max val="5"/></c:scaling><c:crosses val="max"/></c:valAx>`,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const scale = c.width / 720;
    const isBar = (x: number, y: number) => {
      const [r, g, b] = ctx.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data;
      return r === 255 && g === 0 && b === 128;
    };
    const rightTicks = ctx.getImageData(
      Math.floor(507 * scale),
      Math.floor(52 * scale),
      Math.ceil(28 * scale),
      Math.ceil(264 * scale),
    ).data;
    let rightTickInk = 0;
    for (let i = 0; i < rightTicks.length; i += 4) {
      if ((rightTicks[i] ?? 255) < 175) rightTickInk++;
    }
    return {
      above: isBar(120, 180),
      below: isBar(225, 236),
      oldBaseline: isBar(225, 290),
      rightTickInk,
    };
  });
  expect(marks.above).toBe(true);
  expect(marks.below).toBe(true);
  expect(marks.oldBaseline).toBe(false);
  expect(marks.rightTickInk).toBeGreaterThan(8);
  await captureSlide(page, info, 2907);
});

test("#2907 value axis crosses the boundary of a between-categories slot", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([1, 2, 3, 4])}</c:barChart>
    <c:valAx><c:crossesAt val="3"/><c:crossBetween val="between"/></c:valAx>`,
  );
  const boundaryPixels = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const scale = c.width / 720;
    const pixels = ctx.getImageData(
      Math.round(299 * scale),
      Math.round(57 * scale),
      Math.ceil(5 * scale),
      Math.ceil(140 * scale),
    ).data;
    let marks = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (
        (pixels[i] ?? 0) > 190 &&
        (pixels[i] ?? 255) < 247 &&
        (pixels[i + 2] ?? 0) > (pixels[i] ?? 255)
      )
        marks++;
    }
    return marks;
  });
  expect(boundaryPixels).toBeGreaterThan(100);
  await captureSlide(page, info, 2907);
});
