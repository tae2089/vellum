import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3384 displays two rows of text for a horizontal category", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart><c:barDir val="bar"/>${chartSeries([4, 6], "9345B9", ["지도\n사진", "소식"])}</c:barChart>`,
  );
  const bands = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const { data, width, height } = ctx.getImageData(
      Math.round(45 * s),
      Math.round(205 * s),
      Math.round(45 * s),
      Math.round(67 * s),
    );
    const rows = [];
    for (let y = 0; y < height; y++) {
      const row = data.subarray(y * width * 4, (y + 1) * width * 4);
      if (
        row.some(
          (r, i) =>
            i % 4 === 0 && r < 155 && (row[i + 1] ?? 255) < 160 && (row[i + 2] ?? 255) < 180,
        )
      )
        rows.push(y);
    }
    return rows.filter((y, i) => i === 0 || y > (rows[i - 1] ?? y) + 1).length;
  });
  expect(bands).toBe(2);
  await captureSlide(page, info, 3384);
});
