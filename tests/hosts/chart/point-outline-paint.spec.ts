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
      const frame = ctx.getImageData(
        Math.round(x * s),
        Math.round(58 * s),
        Math.round(w * s),
        Math.round(284 * s),
      );
      let red = 0;
      let yellow = 0;
      let redX = 0;
      let yellowX = 0;
      let blue = 0;
      for (let i = 0; i < frame.data.length; i += 4) {
        const r = frame.data[i] ?? 0;
        const g = frame.data[i + 1] ?? 0;
        const b = frame.data[i + 2] ?? 0;
        const col = (i / 4) % frame.width;
        blue += Number(r === 10 && g === 86 && b === 160);
        const outline = r >= 240 && b <= 65;
        // Disjoint green-channel bands: the fallback solid red cannot qualify as yellow.
        const isRed = Number(outline && g < 60);
        const isYellow = Number(outline && g > 185);
        red += isRed;
        redX += col * isRed;
        yellow += isYellow;
        yellowX += col * isYellow;
      }
      return { red, yellow, blue, separation: (yellowX / yellow - redX / red) / s };
    };
    return [stats(60, 243), stats(306, 230)];
  });
  expect(counts[0]?.red).toBeGreaterThan(100);
  expect(counts[0]?.yellow).toBeGreaterThan(100);
  expect(counts[0]?.separation).toBeGreaterThan(60);
  expect(counts[1]).toMatchObject({ red: 0, yellow: 0 });
  expect(counts[0]?.blue).toBeGreaterThan(2000);
  expect(counts[1]?.blue).toBeGreaterThan(2000);
});
