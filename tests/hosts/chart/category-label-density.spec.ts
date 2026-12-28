import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2919 numeric names remain legible with visible gaps in a dense chart", async ({
  page,
}, info) => {
  const values = Array.from({ length: 60 }, (_, i) => 1 + (i % 5));
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries(
      values,
      undefined,
      values.map((_, i) => String(i)),
    )}</c:barChart>`,
    240,
  );
  const result = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const width = Math.round(190 * s);
    const data = ctx.getImageData(
      Math.round(75 * s),
      Math.round(319 * s),
      width,
      Math.round(14 * s),
    ).data;
    const columns = new Set<number>();
    for (let j = 0; j < data.length; j += 4)
      if ((data[j] ?? 255) < 177) columns.add((j / 4) % width);
    let blanks = 0;
    for (let x = 4; x < width - 4; x++)
      if (!columns.has(x - 1) && !columns.has(x) && !columns.has(x + 1)) blanks++;
    return { density: columns.size / width, spaced: blanks / width };
  });
  expect(result.density).toBeGreaterThan(0.25);
  expect(result.spaced).toBeGreaterThan(0.22);
  await captureSlide(page, info, 2919);
});
