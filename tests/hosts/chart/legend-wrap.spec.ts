import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2526 narrow chart reserves room for multiple distinct legend rows", async ({
  page,
}, info) => {
  const series = Array.from({ length: 8 }, (_, i) =>
    chartSeries([i + 1], `FF${(18 + i * 25).toString(16).padStart(2, "0")}80`).replace(
      "<c:ser>",
      `<c:ser><c:tx><c:v>Branch ${i + 1}</c:v></c:tx>`,
    ),
  ).join("");
  const canvas = await openChart(
    page,
    `<c:barChart>${series}</c:barChart><c:catAx><c:delete val="1"/></c:catAx>`,
    230,
    300,
    "<c:legend/>",
  );
  const textRows = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const width = Math.round(175 * s);
    const data = ctx.getImageData(
      Math.round(80 * s),
      Math.round(288 * s),
      width,
      Math.round(50 * s),
    ).data;
    const rows = new Set<number>();
    for (let i = 0; i < data.length; i += 4)
      if ((data[i] ?? 255) < 145) rows.add(Math.floor(i / 4 / width));
    return rows.size / s;
  });
  expect(textRows).toBeGreaterThan(12);
  await captureSlide(page, info, 2526);
});
