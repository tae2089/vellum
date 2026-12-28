import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2515 paints only the selected data point's custom text", async ({ page }, info) => {
  const plot =
    '<c:dLbls><c:dLbl><c:idx val="2"/><c:tx><c:rich><a:p><a:r><a:t>Reviewed</a:t></a:r></a:p></c:rich></c:tx><c:showVal val="1"/><c:dLblPos val="inBase"/></c:dLbl></c:dLbls>';
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([4, 3, 5], "0075CC")}${plot}</c:barChart>`,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const count = (x: number) =>
      ctx
        .getImageData(
          Math.round(x * s),
          Math.round(300 * s),
          Math.round(60 * s),
          Math.round(14 * s),
        )
        .data.filter((r, i, d) => i % 4 === 0 && r > 175 && (d[i + 1] ?? 0) > 175).length;
    return [count(120), count(271), count(421)];
  });
  expect(marks[2]).toBeGreaterThan(18);
  expect(marks[0]).toBeLessThan(5);
  expect(marks[1]).toBeLessThan(5);
  await captureSlide(page, info, 2515);
});
