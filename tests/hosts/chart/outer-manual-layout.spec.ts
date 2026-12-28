import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

const layout = (target: string) =>
  `<c:layout><c:manualLayout><c:layoutTarget val="${target}"/><c:x val="0.2"/><c:y val="0.2"/><c:w val="0.5"/><c:h val="0.5"/></c:manualLayout></c:layout>`;
test("#3394 outer uses room inside the manual rectangle for axis labels", async ({
  page,
}, info) => {
  const sample = `<c:barChart>${chartSeries([3, 7], "B93896", ["이전 방문", "오늘 방문"])}</c:barChart>`;
  const measure = async (target: string) => {
    const canvas = await openChart(page, layout(target) + sample);
    return canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Missing canvas context");
      const s = c.width / 720;
      const { data, width, height } = ctx.getImageData(
        Math.round(135 * s),
        Math.round(85 * s),
        Math.round(270 * s),
        Math.round(185 * s),
      );
      for (let y = 0; y < height; y++) {
        const row = data.subarray(y * width * 4, (y + 1) * width * 4);
        if (
          row.some(
            (r, i) =>
              i % 4 === 0 &&
              r > 170 &&
              r < 200 &&
              (row[i + 1] ?? 255) < 80 &&
              (row[i + 2] ?? 255) > 120 &&
              (row[i + 2] ?? 255) < 165,
          )
        )
          return y / s;
      }
      return -1;
    });
  };
  const inner = await measure("inner");
  const outer = await measure("outer");
  expect(inner).toBeGreaterThan(0);
  expect(outer).toBeGreaterThan(inner + 5);
  await captureSlide(page, info, 3394);
});
