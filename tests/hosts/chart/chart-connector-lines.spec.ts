import { expect, type Page, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

const decoration = (tag: string) =>
  `<c:${tag}><c:spPr><a:ln w="25400"><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill></a:ln></c:spPr></c:${tag}>`;
async function checkGreen(page: Page, xml: string) {
  const canvas = await openChart(page, xml);
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const colors = ctx.getImageData(
      Math.round(76 * s),
      Math.round(50 * s),
      Math.round(440 * s),
      Math.round(266 * s),
    ).data;
    return colors.filter(
      (r, i, d) => i % 4 === 0 && r < 120 && (d[i + 1] ?? 0) > 130 && (d[i + 2] ?? 255) < 170,
    ).length;
  });
}

test("#2572 charts render drop lines and connect stacked bars", async ({ page }, info) => {
  const drop = await checkGreen(
    page,
    `<c:lineChart>${chartSeries([2, 4])}${decoration("dropLines")}</c:lineChart>`,
  );
  const stack = await checkGreen(
    page,
    `<c:barChart><c:grouping val="stacked"/>${chartSeries([2, 4])}${chartSeries([2, 1], "3280DD")}${decoration("serLines")}</c:barChart>`,
  );
  expect(drop).toBeGreaterThan(20);
  expect(stack).toBeGreaterThan(20);
  await captureSlide(page, info, 2572);
});
