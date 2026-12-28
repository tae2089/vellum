import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2574 Office date categories leave a wider seven-day space", async ({ page }, info) => {
  const category =
    "<c:cat><c:numLit><c:formatCode>m/d</c:formatCode><c:v>46100</c:v><c:v>46101</c:v><c:v>46108</c:v><c:v>46109</c:v></c:numLit></c:cat>";
  const bars = chartSeries([4, 4, 4, 4]).replace(/<c:cat>.*?<\/c:cat>/s, category);
  const canvas = await openChart(
    page,
    `<c:barChart>${bars}</c:barChart><c:dateAx><c:baseTimeUnit val="days"/></c:dateAx>`,
  );
  const groups = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const pixels = ctx.getImageData(
      Math.round(76 * s),
      Math.round(150 * s),
      Math.round(450 * s),
      1,
    ).data;
    const starts = [];
    let prev = false;
    for (let i = 0; i < pixels.length; i += 4) {
      const bar =
        (pixels[i] ?? 0) > 225 && (pixels[i + 1] ?? 255) < 90 && (pixels[i + 2] ?? 255) < 155;
      if (bar && !prev) starts.push(i / 4 / s);
      prev = bar;
    }
    return starts;
  });
  expect(groups).toHaveLength(4);
  const [a = 0, b = 0, c = 0, d = 0] = groups;
  expect(c - b).toBeGreaterThan((b - a) * 5);
  expect(c - b).toBeGreaterThan((d - c) * 5);
  await captureSlide(page, info, 2574);
});
