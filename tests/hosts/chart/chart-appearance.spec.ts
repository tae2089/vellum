import { expect, type Locator, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

async function scan(
  canvas: Locator,
  box: [number, number, number, number],
  color: [number, number, number],
  tolerance = 0,
) {
  return canvas.evaluate(
    (c: HTMLCanvasElement, { box, color, tolerance }) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Missing canvas context");
      const s = c.width / 720;
      const [x, y, w, h] = box;
      const { data } = ctx.getImageData(
        Math.round(x * s),
        Math.round(y * s),
        Math.round(w * s),
        Math.round(h * s),
      );
      return data.filter(
        (r, i) =>
          i % 4 === 0 &&
          [r, data[i + 1] ?? 255, data[i + 2] ?? 255].every(
            (v, n) => Math.abs(v - (color[n] ?? 0)) <= tolerance,
          ),
      ).length;
    },
    { box, color, tolerance },
  );
}

test("#2532 applies plot styling and visibly separates the pie slices", async ({ page }, info) => {
  const bars = chartSeries([4, 4]).replace(
    "</c:spPr>",
    '<a:ln w="25400"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></c:spPr>',
  );
  const space =
    '<c:spPr><a:solidFill><a:srgbClr val="223344"/></a:solidFill></c:spPr><c:txPr><a:p><a:pPr><a:defRPr sz="1600" b="1"><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>';
  const title =
    "<c:title><c:tx><c:rich><a:p><a:r><a:t>Title</a:t></a:r></a:p></c:rich></c:tx></c:title>";
  const barCanvas = await openChart(
    page,
    `<c:barChart><c:gapWidth val="500"/>${bars}</c:barChart>`,
    500,
    300,
    title,
    space,
  );
  expect(await scan(barCanvas, [45, 80, 26, 150], [34, 51, 68])).toBeGreaterThan(500);
  expect(await scan(barCanvas, [235, 43, 110, 22], [255, 255, 0], 10)).toBeGreaterThan(15);
  expect(await scan(barCanvas, [150, 115, 70, 1], [255, 0, 128])).toBeLessThan(45);
  expect(await scan(barCanvas, [150, 115, 70, 10], [0, 0, 0])).toBeGreaterThan(10);
  const pie = chartSeries([2, 2]).replace("<c:ser>", '<c:ser><c:explosion val="35"/>');
  const pieCanvas = await openChart(page, `<c:pieChart>${pie}</c:pieChart>`, 500, 300, "", space);
  expect(await scan(pieCanvas, [280, 160, 20, 30], [34, 51, 68])).toBeGreaterThan(300);
  await captureSlide(page, info, 2532);
});
