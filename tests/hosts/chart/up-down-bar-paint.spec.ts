import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

const looks =
  '<c:upDownBars><c:upBars><c:spPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="F40F80"/></a:gs><a:gs pos="100000"><a:srgbClr val="30DB45"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></c:spPr></c:upBars><c:downBars><c:spPr><a:pattFill prst="ltDnDiag"><a:fgClr><a:srgbClr val="991600"/></a:fgClr><a:bgClr><a:srgbClr val="FFE67E"/></a:bgClr></a:pattFill></c:spPr></c:downBars></c:upDownBars>';

test("#3743 renders a smooth gradient in the up bar and a two-color pattern in the down bar", async ({
  page,
}) => {
  const canvas = await openChart(
    page,
    `<c:lineChart>${chartSeries([1, 5], "08256C")}${chartSeries([4, 2], "303545")}${looks}</c:lineChart>`,
  );
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing Canvas context");
    const scale = c.width / 720;
    const colors = (x: number) => {
      const rgba = ctx.getImageData(
        Math.round(x * scale),
        Math.round(105 * scale),
        Math.round(35 * scale),
        Math.round(170 * scale),
      ).data;
      const tally = new Map<number, number>();
      for (let i = 0; i < rgba.length; i += 4) {
        const rgb = (rgba[i] ?? 0) * 65536 + (rgba[i + 1] ?? 0) * 256 + (rgba[i + 2] ?? 0);
        tally.set(rgb, (tally.get(rgb) ?? 0) + 1);
      }
      return tally;
    };
    const up = colors(172);
    const down = colors(398);
    return [up.size, down.get(0x991600), down.get(0xffe67e)];
  });
  expect(counts[0]).toBeGreaterThan(40);
  expect(counts[1]).toBeGreaterThan(20);
  expect(counts[2]).toBeGreaterThan(200);
});
