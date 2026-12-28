import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2522 year groups render in a separate row below their quarters", async ({ page }, info) => {
  const pt = (i: number, v: string) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`;
  const xml = `<c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:ptCount val="4"/><c:lvl>${["1Q", "2Q", "1Q", "2Q"].map((v, i) => pt(i, v)).join("")}</c:lvl><c:lvl>${pt(0, "2025")}${pt(2, "2026")}</c:lvl></c:multiLvlStrCache></c:multiLvlStrRef></c:cat>`;
  const series = chartSeries([5, 8, 7, 6]).replace(/<c:cat>.*?<\/c:cat>/s, xml);
  const canvas = await openChart(page, `<c:barChart>${series}</c:barChart>`);
  const twoGroupCenters = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const scan = (x: number) =>
      ctx
        .getImageData(
          Math.round(x * s),
          Math.round(317 * s),
          Math.round(26 * s),
          Math.round(18 * s),
        )
        .data.filter(
          (r, i, d) => i % 4 === 0 && r < 120 && (d[i + 1] ?? 255) < 135 && (d[i + 2] ?? 255) < 155,
        ).length;
    return [scan(176), scan(401)];
  });
  for (const ink of twoGroupCenters) expect(ink).toBeGreaterThan(10);
  await captureSlide(page, info, 2522);
});
