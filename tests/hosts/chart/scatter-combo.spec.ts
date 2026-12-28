import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3388 draws scatter dots at uneven numeric distances alongside a line", async ({
  page,
}, info) => {
  const points =
    "<c:xVal><c:numLit><c:v>1</c:v><c:v>3</c:v><c:v>8</c:v></c:numLit></c:xVal><c:yVal><c:numLit><c:v>6</c:v><c:v>6</c:v><c:v>6</c:v></c:numLit></c:yVal>";
  const dots = chartSeries([0, 0, 0], "00A854").replace(/<c:val>.*?<\/c:val>/s, points);
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([2, 3, 2])}</c:lineChart><c:scatterChart><c:scatterStyle val="marker"/>${dots}</c:scatterChart><c:valAx><c:scaling><c:min val="0"/><c:max val="8"/></c:scaling></c:valAx>`,
    500,
    300,
    "<c:legend/>",
  );
  const centers = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const frame = ctx.getImageData(
      Math.round(70 * s),
      Math.round(65 * s),
      Math.round(457 * s),
      Math.round(230 * s),
    );
    const columns = new Set<number>();
    for (let i = 0; i < frame.data.length; i += 4) {
      if (
        (frame.data[i] ?? 255) < 45 &&
        (frame.data[i + 1] ?? 0) > 130 &&
        (frame.data[i + 2] ?? 255) < 120
      )
        columns.add((i / 4) % frame.width);
    }
    const xs = [...columns].sort((a, b) => a - b);
    return xs.filter((x, i) => i === 0 || x > (xs[i - 1] ?? x) + 1);
  });
  expect(centers).toHaveLength(3);
  const [a = 0, b = 0, c = 0] = centers;
  expect(c - b).toBeGreaterThan((b - a) * 2);
  await captureSlide(page, info, 3388);
});
