import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

const series = (name: string, order: number, color: string) =>
  chartSeries([5, 5], color).replace(
    "<c:ser>",
    `<c:ser><c:order val="${order}"/><c:tx><c:v>${name}</c:v></c:tx>`,
  );

test("#2707 paints the first ordered series at the left of each cluster", async ({
  page,
}, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart><c:grouping val="clustered"/>${series("Second", 1, "FF0080")}${series("First", 0, "0080FF")}</c:barChart>`,
    500,
    300,
    "<c:legend/>",
  );
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [135, 215].map((x) =>
      Array.from(ctx.getImageData(Math.round(x * s), Math.round(120 * s), 1, 1).data.slice(0, 3)),
    );
  });
  expect(colors).toEqual([
    [0, 128, 255],
    [255, 0, 128],
  ]);
  await captureSlide(page, info, 2707);
});
