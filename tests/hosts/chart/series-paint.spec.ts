import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

const fill = (values: number[], paint: string) =>
  chartSeries(values).replace(/<c:spPr>.*?<\/c:spPr>/, `<c:spPr>${paint}</c:spPr>`);

test("#2521 transparent stacked bases leave white and rest show their representative colors", async ({
  page,
}, info) => {
  const base = fill([3, 3], "<a:noFill/>");
  const gradient = fill(
    [2, 1],
    '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="17BB55"/></a:gs><a:gs pos="100000"><a:srgbClr val="0080FF"/></a:gs></a:gsLst></a:gradFill>',
  );
  const pattern = fill(
    [1, 1],
    '<a:pattFill prst="pct50"><a:fgClr><a:srgbClr val="FFB000"/></a:fgClr></a:pattFill>',
  );
  const canvas = await openChart(
    page,
    `<c:barChart><c:grouping val="stacked"/>${base}${gradient}${pattern}</c:barChart>`,
  );
  const colors = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [236, 127, 69].map((y) =>
      Array.from(ctx.getImageData(Math.round(185 * s), Math.round(y * s), 1, 1).data.slice(0, 3)),
    );
  });
  expect(colors).toEqual([
    [255, 255, 255],
    [23, 187, 85],
    [255, 176, 0],
  ]);
  await captureSlide(page, info, 2521);
});
