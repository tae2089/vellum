import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2692 draws saved cell text at enabled chart data points", async ({ page }, info) => {
  const pts = ["Cell one", "Cell two", "Cell three"]
    .map((value, i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`)
    .join("");
  const cache = `<c:extLst><c:ext><c15:datalabelsRange><c15:dlblRangeCache>${pts}</c15:dlblRangeCache></c15:datalabelsRange></c:ext></c:extLst>`;
  const series = chartSeries([2, 3, 5], "0075CC").replace("</c:ser>", `${cache}</c:ser>`);
  const labels =
    '<c:dLbls><c:extLst><c:ext><c15:showDataLabelsRange val="1"/></c:ext></c:extLst><c:dLblPos val="inBase"/></c:dLbls>';
  const canvas = await openChart(page, `<c:barChart>${series}${labels}</c:barChart>`);
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [120, 271, 420].map(
      (x) =>
        ctx
          .getImageData(
            Math.round(x * s),
            Math.round(302 * s),
            Math.round(61 * s),
            Math.round(12 * s),
          )
          .data.filter((r, i, d) => i % 4 === 0 && r > 165 && (d[i + 1] ?? 0) > 165).length,
    );
  });
  for (const marks of ink) expect(marks).toBeGreaterThan(16);
  await captureSlide(page, info, 2692);
});
