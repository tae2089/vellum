import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3397 paints both colors of a directional chart-background gradient", async ({
  page,
}, info) => {
  const gradient =
    '<c:spPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="3399DD"/></a:gs><a:gs pos="100000"><a:srgbClr val="FA5533"/></a:gs></a:gsLst><a:lin ang="0" scaled="1"/></a:gradFill></c:spPr>';
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([3, 7], "112A56")}</c:barChart>`,
    500,
    300,
    "",
    gradient,
  );
  const [left, right] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    return [53, 532].map((x) =>
      Array.from(ctx.getImageData(Math.round(x * s), Math.round(70 * s), 1, 1).data),
    );
  });
  expect(left?.[0]).toBeLessThan(80);
  expect(left?.[2]).toBeGreaterThan(190);
  expect(right?.[0]).toBeGreaterThan(225);
  expect(right?.[2]).toBeLessThan(85);
  await captureSlide(page, info, 3397);
});
