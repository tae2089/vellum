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

test("#4104 renders DrawingML presets and keeps the fallback for unknown colors", async ({
  page,
}) => {
  const preset = (value: string) => `<a:solidFill><a:prstClr val="${value}"/></a:solidFill>`;
  const bars = [
    fill([6], preset("navy")),
    fill([4], preset("red")),
    fill([5], preset("unknownColor")),
  ];
  const canvas = await openChart(
    page,
    `<c:barChart><c:grouping val="clustered"/>${bars.join("")}</c:barChart>`,
  );
  const visible = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
    const colors = [0x000080, 0xff0000, 0xf59e0b];
    const matches = new Map(colors.map((rgb) => [rgb, 0]));
    for (let i = 0; i < pixels.length; i += 4) {
      const rgb = ((pixels[i] ?? 0) << 16) | ((pixels[i + 1] ?? 0) << 8) | (pixels[i + 2] ?? 0);
      const count = matches.get(rgb);
      if (count !== undefined && pixels[i + 3] === 255) matches.set(rgb, count + 1);
    }
    return [...matches.values()].map((count) => count > 20);
  });
  expect(visible).toEqual([true, true, true]);
});
