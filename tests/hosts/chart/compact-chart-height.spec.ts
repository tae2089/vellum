import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2942 compact chart keeps its plot above the legend and inside its border", async ({
  page,
}, info) => {
  const axes = '<c:valAx><c:scaling><c:min val="0"/><c:max val="5"/></c:scaling></c:valAx>';
  const title =
    "<c:title><c:tx><c:rich><a:p><a:r><a:t>Short</a:t></a:r></a:p></c:rich></c:tx></c:title>";
  const named = (n: string, values: number[], color: string) =>
    chartSeries(values, color, ["가", "나", "다"]).replace(
      "<c:ser>",
      `<c:ser><c:tx><c:v>${n}</c:v></c:tx>`,
    );
  const canvas = await openChart(
    page,
    `<c:barChart>${named("A", [2, 4, 5], "FF0080")}</c:barChart><c:lineChart>${named("선", [1, 2, 3], "0080FF")}</c:lineChart>${axes}`,
    100,
    60,
    `${title}<c:legend/>`,
  );
  const [plotInk, overflowInk, lowTickInk] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const scan = (
      x: number,
      y: number,
      w: number,
      h: number,
      check: (r: number, g: number, b: number) => boolean,
    ) =>
      ctx
        .getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s))
        .data.filter((r, i, d) => i % 4 === 0 && check(r, d[i + 1] ?? 255, d[i + 2] ?? 255)).length;
    return [
      scan(75, 59, 60, 15, (r, g, b) => r > 225 && g < 90 && b > 90 && b < 155),
      scan(41, 101, 99, 22, (r, g, b) => r < 180 || g < 180 || b < 180),
      scan(54, 79, 19, 7, (r, g, b) => r < 150 && g < 150 && b < 180),
    ];
  });
  expect(plotInk).toBeGreaterThan(20);
  expect(overflowInk).toBe(0);
  expect(lowTickInk).toBe(0);
  await captureSlide(page, info, 2942);
});
