import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { chartSlide, chartXml, lineChart, series } from "./chart-deck";

test("#3730 PPTX trendline shows its equation", async ({ page: p }, info) => {
  await p.addInitScript(() => {
    const written: string[] = [];
    Object.assign(window, { written });
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      written.push(text);
      if (max === undefined) fill.call(this, text, x, y);
      else fill.call(this, text, x, y, max);
    };
  });
  const trend =
    '<c:trendline><c:trendlineType val="linear"/><c:dispEq val="1"/><c:dispRSqr val="1"/></c:trendline>';
  const plot = lineChart(
    series(0, "North", ["Jan", "Feb", "Mar"], [3, 5, 7]).replace("</c:ser>", `${trend}</c:ser>`),
  );
  const slide = chartSlide(chartXml(plot));
  await openSlide(p, slide.tree, slide.files);
  await expect
    .poll(() => p.evaluate(() => (window as unknown as { written: string[] }).written))
    .toEqual(expect.arrayContaining(["y = 2x + 1", "R² = 1"]));
  await captureSlide(p, info, 3730);
});
