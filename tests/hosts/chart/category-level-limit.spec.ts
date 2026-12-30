import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#4110 shows the omitted category level count beside the rendered chart", async ({
  page,
}, info) => {
  const levels = Array.from(
    { length: 9 },
    (_, i) => `<c:lvl><c:pt idx="0"><c:v>L${i}</c:v></c:pt></c:lvl>`,
  ).join("");
  const categories = `<c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:ptCount val="1"/>${levels}</c:multiLvlStrCache></c:multiLvlStrRef></c:cat>`;
  const series = chartSeries([5]).replace(/<c:cat>.*?<\/c:cat>/s, categories);
  await openChart(page, `<c:barChart>${series}</c:barChart>`, 560, 350);

  const viewer = page.locator("vellum-viewer").first();
  await viewer.evaluate((element: HTMLElement & { locale: string }) => {
    element.locale = "en";
  });
  const banner = page.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible();
  await page.getByTestId("document-warnings-toggle").click();
  await expect(banner).toContainText(
    "Chart (ppt/charts/chart1.xml): Omitted 1 of the chart's category levels because the limit is 8 per series.",
  );
  await captureSlide(page, info, 4110);

  await viewer.evaluate((element: HTMLElement & { locale: string }) => {
    element.locale = "ko";
  });
  await expect(banner).toContainText("계열당 8단계 한도를 넘어 차트 범주 1단계를 생략했습니다.");
});
