import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

test("#3741 draws a horizontal bar alongside both area and numeric scatter data", async ({
  page,
}) => {
  const ids = (a: number, b: number) => `<c:axId val="${a}"/><c:axId val="${b}"/>`;
  const axis = (id: number, pos: string, max: number) =>
    `<c:valAx><c:axId val="${id}"/><c:axPos val="${pos}"/><c:scaling><c:min val="0"/><c:max val="${max}"/></c:scaling></c:valAx>`;
  const scatter = chartSeries([22, 50], "D51B72").replace(
    /<c:val>.*?<\/c:val>/s,
    "<c:xVal><c:v>65</c:v><c:v>90</c:v></c:xVal><c:yVal><c:v>22</c:v><c:v>50</c:v></c:yVal>",
  );
  const canvas = await openChart(
    page,
    `<c:scatterChart>${scatter}${ids(5, 4)}</c:scatterChart><c:areaChart>${chartSeries([5, 30], "008827")}${ids(3, 4)}</c:areaChart><c:barChart><c:barDir val="bar"/>${chartSeries([2, 4], "1872CC")}${ids(1, 2)}</c:barChart>${axis(5, "t", 100)}${axis(4, "r", 60)}${axis(2, "b", 5)}`,
  );
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const frame = ctx.getImageData(0, 0, c.width, c.height);
    let scatter = 0;
    let area = 0;
    let longestBar = 0;
    for (let y = 0; y < frame.height; y++) {
      let run = 0;
      for (let x = 0; x < frame.width; x++) {
        const i = (y * frame.width + x) * 4;
        const rgb =
          (frame.data[i] ?? 0) * 65536 + (frame.data[i + 1] ?? 0) * 256 + (frame.data[i + 2] ?? 0);
        scatter += Number(rgb === 0xd51b72);
        area += Number(rgb === 0x008827);
        run = rgb === 0x1872cc ? run + 1 : 0;
        longestBar = Math.max(longestBar, run);
      }
    }
    return { scatter, area, longestBar, width: c.width };
  });
  expect(counts.scatter).toBeGreaterThan(20);
  expect(counts.area).toBeGreaterThan(350);
  expect(counts.longestBar).toBeGreaterThan(counts.width * 0.34);
});
