import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2917 uses accounting parentheses without drawing the padding characters", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([4, -2, 3, -5])}</c:barChart>
    <c:valAx><c:scaling><c:min val="-5"/><c:max val="5"/></c:scaling><c:numFmt formatCode="#,##0_);(#,##0)"/></c:valAx>`,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const width = Math.round(32 * s);
    const inkWidth = (y: number) => {
      const data = ctx.getImageData(
        Math.round(42 * s),
        Math.round(y * s),
        width,
        Math.round(11 * s),
      ).data;
      const pixels = new Set<number>();
      for (let i = 0; i < data.length; i += 4)
        if ((data[i] ?? 255) < 165) pixels.add((i / 4) % width);
      return pixels.size / s;
    };
    return { positive: inkWidth(49), negative: inkWidth(309) };
  });
  expect(marks.positive).toBeGreaterThan(1);
  expect(marks.positive).toBeLessThan(8);
  expect(marks.negative).toBeGreaterThan(marks.positive + 1);
  await captureSlide(page, info, 2917);
});
