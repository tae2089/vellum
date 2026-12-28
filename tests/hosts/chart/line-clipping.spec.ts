import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2913 clips line and marker pixels outside explicit plot bounds", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([1, 3, 5, 2])}</c:lineChart><c:valAx><c:scaling><c:min val="2"/><c:max val="4"/></c:scaling></c:valAx>`,
  );
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
    const scale = c.width / 720;
    let inside = 0;
    let outside = 0;
    let tipOfBottomMarker = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] !== 255 || (pixels[i + 1] ?? 255) > 190 || (pixels[i + 2] ?? 255) > 225)
        continue;
      const y = Math.floor(i / 4 / c.width) / scale;
      const x = ((i / 4) % c.width) / scale;
      if (y < 49 || y > 320) outside++;
      else inside++;
      if (y >= 317 && y < 320 && x > 466 && x < 473) tipOfBottomMarker++;
    }
    return { inside, outside, tipOfBottomMarker };
  });
  expect(counts.inside).toBeGreaterThan(100);
  expect(counts.outside).toBe(0);
  expect(counts.tipOfBottomMarker).toBeGreaterThan(0);
  await captureSlide(page, info, 2913);
});
