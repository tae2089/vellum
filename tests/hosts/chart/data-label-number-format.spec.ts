import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2714 writes units and grouping in data labels independently of the axis", async ({
  page,
}, info) => {
  const labels =
    '<c:dLbls><c:showVal val="1"/><c:dLblPos val="inBase"/><c:numFmt formatCode="#,##0&quot; units&quot;" sourceLinked="0"/></c:dLbls>';
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([1500, 2500, 1200, 3000], "0075CC")}${labels}</c:barChart>`,
  );
  const inkWidth = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const w = Math.round(66 * s);
    const data = ctx.getImageData(
      Math.round(100 * s),
      Math.round(302 * s),
      w,
      Math.round(12 * s),
    ).data;
    const cols = new Set<number>();
    for (let i = 0; i < data.length; i += 4)
      if ((data[i] ?? 0) > 140 && (data[i + 1] ?? 0) > 165) cols.add((i / 4) % w);
    return cols.size / s;
  });
  expect(inkWidth).toBeGreaterThan(23);
  await captureSlide(page, info, 2714);
});
