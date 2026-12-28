import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3396 canvas draws chart title runs with independent color and weight", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const relevant: Array<{ text: string; color: string; font: string }> = [];
    Object.assign(window, { chartTitleRuns: relevant });
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text.includes("주간") || text.includes("방문"))
        relevant.push({ text, color: String(this.fillStyle), font: this.font });
      original.call(this, text, x, y, maxWidth);
    };
  });
  const title =
    '<c:title><c:tx><c:rich><a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="CC2211"/></a:solidFill></a:rPr><a:t>주간</a:t></a:r><a:r><a:rPr b="0"/><a:t> 방문</a:t></a:r></a:p></c:rich></c:tx></c:title>';
  await openChart(
    page,
    `<c:barChart>${chartSeries([8, 5], "3388AA")}</c:barChart>`,
    500,
    300,
    title,
  );
  const draws = await page.evaluate(
    () =>
      (window as Window & { chartTitleRuns: Array<{ text: string; color: string; font: string }> })
        .chartTitleRuns,
  );
  expect(draws).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        text: "주간",
        color: "#cc2211",
        font: expect.stringMatching(/(?:bold|700)/),
      }),
      expect.objectContaining({ text: expect.stringMatching(/방문/), color: "#0f172a" }),
    ]),
  );
  await captureSlide(page, info, 3396);
});
