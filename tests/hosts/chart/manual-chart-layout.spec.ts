import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2580 manual legend and plot move to the requested corners", async ({ page }, info) => {
  const placement = (x: number, y: number, w?: number, h?: number) =>
    `<c:layout><c:manualLayout><c:x val="${x}"/><c:y val="${y}"/>${w ? `<c:w val="${w}"/>` : ""}${h ? `<c:h val="${h}"/>` : ""}</c:manualLayout></c:layout>`;
  const canvas = await openChart(
    page,
    `${placement(0.15, 0.55, 0.5, 0.3)}<c:barChart>${chartSeries([5, 10])}</c:barChart>`,
    500,
    300,
    `<c:legend>${placement(0.02, 0.02)}</c:legend>`,
  );
  const [legend, topPlot, lowerPlot] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const scan = (x: number, y: number, w: number, h: number) =>
      ctx
        .getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s))
        .data.filter(
          (r, i, d) => i % 4 === 0 && r > 225 && (d[i + 1] ?? 255) < 90 && (d[i + 2] ?? 255) < 155,
        ).length;
    return [scan(49, 45, 20, 16), scan(125, 100, 225, 100), scan(125, 225, 225, 63)];
  });
  expect(legend).toBeGreaterThan(20);
  expect(topPlot).toBe(0);
  expect(lowerPlot).toBeGreaterThan(1000);
  await captureSlide(page, info, 2580);
});
