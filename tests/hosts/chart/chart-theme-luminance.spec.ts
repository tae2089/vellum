import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3480 PPTX draws an accent tint without changing its untinted sibling", async ({
  page,
}, info) => {
  const scheme = (mods: string) =>
    `<c:spPr><a:solidFill><a:schemeClr val="accent1">${mods}</a:schemeClr></a:solidFill></c:spPr>`;
  const series = (mods: string) =>
    chartSeries([8, 5]).replace(/<c:spPr>.*?<\/c:spPr>/, scheme(mods));
  const canvas = await openChart(
    page,
    `<c:barChart>${series('<a:lumMod val="40000"/><a:lumOff val="60000"/>')}${series("")}</c:barChart>`,
    500,
    300,
    "",
    "",
    {
      "ppt/theme/theme1.xml": Buffer.from(
        '<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="204060"/></a:accent1></a:clrScheme></a:themeElements></a:theme>',
      ),
    },
  );
  const [tinted, plain] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const pixels = ctx.getImageData(
      Math.round(80 * s),
      Math.round(80 * s),
      Math.round(425 * s),
      Math.round(225 * s),
    ).data;
    const count = (r: number, g: number, b: number) =>
      pixels.filter(
        (v, i) =>
          i % 4 === 0 &&
          Math.abs(v - r) < 5 &&
          Math.abs((pixels[i + 1] ?? 255) - g) < 5 &&
          Math.abs((pixels[i + 2] ?? 255) - b) < 5,
      ).length;
    return [count(140, 179, 217), count(32, 64, 96)];
  });
  expect(tinted).toBeGreaterThan(1200);
  expect(plain).toBeGreaterThan(1200);
  await captureSlide(page, info, 3480);
});
