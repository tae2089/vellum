import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2460 reverses line categories and spaces log decades evenly", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([1, 10, 100])}</c:lineChart>
    <c:catAx><c:scaling><c:orientation val="maxMin"/></c:scaling></c:catAx>
    <c:valAx><c:scaling><c:logBase val="10"/><c:min val="1"/><c:max val="100"/></c:scaling></c:valAx>`,
  );
  const hits = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [
      [151, 52],
      [301, 184],
      [451, 316],
    ].map(([x = 0, y = 0]) => {
      const data = ctx.getImageData(
        Math.ceil((x - 4) * s),
        Math.ceil((y - 4) * s),
        Math.floor(8 * s),
        Math.floor(8 * s),
      ).data;
      let marks = 0;
      for (let i = 0; i < data.length; i += 4)
        if (data[i] === 255 && (data[i + 1] ?? 255) < 145 && (data[i + 2] ?? 255) < 210) marks++;
      return marks;
    });
  });
  for (const hit of hits) expect(hit).toBeGreaterThan(5);
  await captureSlide(page, info, 2460);
});
