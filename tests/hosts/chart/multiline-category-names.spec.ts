import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2916 saved line breaks draw two horizontal label rows", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([2, 4], undefined, ["First half&#10;2024", "Second half&#10;2024"])}</c:barChart>`,
  );
  const rows = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const count = (y: number) =>
      ctx
        .getImageData(
          Math.round(135 * s),
          Math.round(y * s),
          Math.round(114 * s),
          Math.round(8 * s),
        )
        .data.filter((r, i) => i % 4 === 0 && r < 160).length;
    return [count(308), count(318)];
  });
  for (const ink of rows) expect(ink).toBeGreaterThan(9);
  await captureSlide(page, info, 2916);
});
