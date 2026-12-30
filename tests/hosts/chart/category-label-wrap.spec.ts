import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

test("#4105 wraps the category at the later whole-word boundary", async ({ page }) => {
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    const labels = new Set<string>();
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      labels.add(text);
      return original.call(this, text, x, y, maxWidth);
    };
    Object.assign(window, { wrappedLabels: labels });
  });
  await openChart(
    page,
    `<c:barChart>${chartSeries([5, 3, 4, 2], "2C70CC", ["A BBBB CCC", "West", "East", "North"])}</c:barChart>`,
    228,
    260,
  );
  await expect
    .poll(() =>
      page.evaluate(() => [...(window as unknown as { wrappedLabels: Set<string> }).wrappedLabels]),
    )
    .toEqual(expect.arrayContaining(["A BBBB", "CCC"]));
});
