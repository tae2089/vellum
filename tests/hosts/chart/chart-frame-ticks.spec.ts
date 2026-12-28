import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2666 chart frame is rounded and red with explicit crossing marks", async ({
  page,
}, info) => {
  const decorated =
    '<c:catAx><c:majorTickMark val="cross"/></c:catAx><c:valAx><c:majorTickMark val="out"/><c:scaling><c:min val="0"/><c:max val="5"/></c:scaling></c:valAx>';
  const space =
    '<c:roundedCorners val="1"/><c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="FF2200"/></a:solidFill></a:ln></c:spPr>';
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([1, 5])}</c:barChart>${decorated}`,
    500,
    300,
    "",
    space,
  );
  const [border, corner, ticks] = await canvas.evaluate((c: HTMLCanvasElement) => {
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
    const red = (r: number, g: number, b: number) => r > 225 && g < 130 && b < 120;
    return [
      scan(110, 39, 300, 3, red),
      scan(39, 39, 4, 4, red),
      scan(
        184,
        315,
        10,
        4,
        (r, g, b) => r > 150 && r < 240 && g > 160 && g < 244 && b > 180 && b < 250,
      ),
    ];
  });
  expect(border).toBeGreaterThan(100);
  expect(corner).toBe(0);
  expect(ticks).toBeGreaterThan(0);
  await captureSlide(page, info, 2666);
});
