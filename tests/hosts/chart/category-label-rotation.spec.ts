import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2908 honors the explicit vertical label rotation on a wide plot", async ({ page }, info) => {
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([1, 2, 3], undefined, ["Seoul Office", "Busan Office", "Daegu Office"])}</c:barChart>
    <c:catAx><c:txPr><a:bodyPr rot="-5400000" vert="horz"/></c:txPr></c:catAx>`,
    500,
    330,
  );
  const box = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const width = Math.round(70 * s);
    const data = ctx.getImageData(
      Math.round(116 * s),
      Math.round(270 * s),
      width,
      Math.round(97 * s),
    ).data;
    const xs = new Set<number>();
    const ys = new Set<number>();
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 255) > 170) continue;
      xs.add((i / 4) % width);
      ys.add(Math.floor(i / 4 / width));
    }
    return { w: xs.size / s, h: ys.size / s };
  });
  expect(box.h).toBeGreaterThan(20);
  expect(box.h).toBeGreaterThan(2 * box.w);
  await captureSlide(page, info, 2908);
});
