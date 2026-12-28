import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

test("#3744 paints both ends of a point outline without recoloring either bar interior", async ({
  page,
}) => {
  const outline =
    '<c:dPt><c:idx val="0"/><c:spPr><a:ln w="152400"><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FC1515"/></a:gs><a:gs pos="100000"><a:srgbClr val="FFDE05"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></a:ln></c:spPr></c:dPt>';
  const series = chartSeries([5, 8], "0A56A0").replace("</c:ser>", `${outline}</c:ser>`);
  const canvas = await openChart(page, `<c:barChart>${series}</c:barChart>`);
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const stats = (x: number, w: number) => {
      const rgba = ctx.getImageData(
        Math.round(x * s),
        Math.round(58 * s),
        Math.round(w * s),
        Math.round(284 * s),
      ).data;
      let warm = 0;
      let yellow = 0;
      let blue = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const rgb = (rgba[i] ?? 0) * 65536 + (rgba[i + 1] ?? 0) * 256 + (rgba[i + 2] ?? 0);
        warm += Number(rgb >= 0xfa0000 && (rgba[i + 1] ?? 255) < 60);
        yellow += Number(rgb >= 0xfabe00 && (rgba[i + 2] ?? 255) < 45);
        blue += Number(rgb === 0x0a56a0);
      }
      return { warm, yellow, blue };
    };
    return [stats(60, 243), stats(306, 230)];
  });
  expect(counts[0]?.warm).toBeGreaterThan(100);
  expect(counts[0]?.yellow).toBeGreaterThan(100);
  expect(counts[1]).toMatchObject({ warm: 0, yellow: 0 });
  expect(counts[0]?.blue).toBeGreaterThan(2000);
  expect(counts[1]?.blue).toBeGreaterThan(2000);
});
