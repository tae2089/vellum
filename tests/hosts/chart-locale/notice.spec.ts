import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "../chart/chart-fixture";

test("#3386 an open chart switches its Canvas notice with the viewer locale", async ({
  page: p,
}) => {
  await p.addInitScript(() => {
    const notices: string[] = [];
    Object.assign(window, { chartNotices: notices });
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text.includes("Unsupported chart") || text.includes("지원하지 않는 차트"))
        notices.push(text);
      if (maxWidth === undefined) original.call(this, text, x, y);
      else original.call(this, text, x, y, maxWidth);
    };
  });
  await openChart(
    p,
    `<c:barChart>${chartSeries([5, 8], "4472C4", ["첫째 날", "둘째 날"])}</c:barChart><c:radarChart/>`,
  );
  const notices = () =>
    p.evaluate(() => (window as unknown as { chartNotices: string[] }).chartNotices);
  await expect.poll(notices).toContain("Unsupported chart series: radarChart");
  await p.locator("vellum-viewer").evaluate((viewer: HTMLElement & { locale?: string }) => {
    viewer.locale = "ko";
  });
  await expect
    .poll(async () => (await notices()).some((n) => n.startsWith("지원하지 않는 차트")))
    .toBe(true);
});
