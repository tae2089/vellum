import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3395 a point-only red contour leaves the column's blue interior intact", async ({
  page,
}, info) => {
  const point =
    '<c:dPt><c:idx val="0"/><c:spPr><a:ln w="38100"><a:solidFill><a:srgbClr val="FF2200"/></a:solidFill></a:ln></c:spPr></c:dPt>';
  const series = chartSeries([6, 8], "0055AA").replace("</c:spPr>", `</c:spPr>${point}`);
  const canvas = await openChart(page, `<c:barChart>${series}</c:barChart>`);
  const [red, blue] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const pixels = ctx.getImageData(
      Math.round(98 * s),
      Math.round(105 * s),
      Math.round(178 * s),
      Math.round(140 * s),
    ).data;
    const count = (r: number, g: number, b: number) =>
      pixels.filter(
        (v, i) =>
          i % 4 === 0 &&
          Math.abs(v - r) < 15 &&
          Math.abs((pixels[i + 1] ?? 255) - g) < 15 &&
          Math.abs((pixels[i + 2] ?? 255) - b) < 15,
      ).length;
    return [count(255, 34, 0), count(0, 85, 170)];
  });
  expect(blue).toBeGreaterThan(2000);
  expect(red).toBeGreaterThan(100);
  expect(red).toBeLessThan(blue / 3);
  await captureSlide(page, info, 3395);
});
