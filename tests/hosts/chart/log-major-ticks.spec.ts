import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3383 renders a label for each visible decade on a tall value axis", async ({
  page,
}, info) => {
  const axes =
    '<c:valAx><c:scaling><c:logBase val="10"/><c:min val="1"/><c:max val="10000"/></c:scaling></c:valAx>';
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([1, 100, 10000])}</c:lineChart>${axes}`,
  );
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    return [53, 116, 181, 246, 312].map((y) => {
      const w = Math.round(36 * s);
      const data = ctx.getImageData(
        Math.round(41 * s),
        Math.round((y - 4) * s),
        w,
        Math.round(12 * s),
      ).data;
      return data.filter(
        (r, i, d) => i % 4 === 0 && r < 150 && (d[i + 1] ?? 255) < 155 && (d[i + 2] ?? 255) < 170,
      ).length;
    });
  });
  for (const ink of counts) expect(ink).toBeGreaterThan(2);
  await captureSlide(page, info, 3383);
});
