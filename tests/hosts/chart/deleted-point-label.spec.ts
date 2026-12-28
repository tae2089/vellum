import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#2909 hides only the second value label inside the bars", async ({ page }, info) => {
  const field =
    '<c:tx><c:rich><a:p><a:fld type="VALUE"><a:t>[VALUE]</a:t></a:fld></a:p></c:rich></c:tx>';
  const first = `<c:dLbl><c:idx val="0"/>${field}</c:dLbl>`;
  const second = `<c:dLbl><c:idx val="1"/><c:delete val="1"/>${field}</c:dLbl>`;
  const labels = `<c:dLbls>${first}${second}<c:showVal val="1"/><c:dLblPos val="inBase"/></c:dLbls>`;
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([4, 1, 3, 5], "0075CC")}${labels}</c:barChart>`,
  );
  const marks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    return [120, 232, 345, 457].map(
      (x) =>
        ctx
          .getImageData(
            Math.round(x * s),
            Math.round(302 * s),
            Math.round(25 * s),
            Math.round(12 * s),
          )
          .data.filter((r, i, d) => i % 4 === 0 && r > 165 && (d[i + 1] ?? 0) > 165).length,
    );
  });
  for (const i of [0, 2, 3]) expect(marks[i]).toBeGreaterThan(3);
  expect(marks[0]).toBeLessThan(22);
  expect(marks[1]).toBeLessThan(3);
  await captureSlide(page, info, 2909);
});
