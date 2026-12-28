import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3382 the stack boundary for 10 of 100 lies halfway up a base-ten chart", async ({
  page,
}, info) => {
  const axis =
    '<c:valAx><c:scaling><c:min val="1"/><c:max val="100"/><c:logBase val="10"/></c:scaling></c:valAx>';
  const canvas = await openChart(
    page,
    `<c:barChart><c:grouping val="stacked"/>${chartSeries([10], "0080C0")}${chartSeries([90], "EE55AA")}</c:barChart>${axis}`,
  );
  const top = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const data = ctx.getImageData(
      Math.round(300 * s),
      Math.round(60 * s),
      1,
      Math.round(245 * s),
    ).data;
    for (let i = 0; i < data.length; i += 4)
      if ((data[i] ?? 255) < 25 && (data[i + 1] ?? 0) > 100 && (data[i + 2] ?? 0) > 170)
        return 60 + i / 4 / s;
    return -1;
  });
  expect(top).toBeGreaterThan(175);
  expect(top).toBeLessThan(195);
  await captureSlide(page, info, 3382);
});
