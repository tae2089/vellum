import { expect, test } from "@playwright/test";
import { captureSlide } from "../pptx-table-fixture";
import { chartSeries, openChart } from "./chart-fixture";

test("#3385 a dark chart style uses the theme backdrop and readable title", async ({
  page,
}, info) => {
  const title =
    "<c:title><c:tx><c:rich><a:p><a:r><a:t>야간 방문</a:t></a:r></a:p></c:rich></c:tx></c:title>";
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([3, 8], "6A9EDB")}</c:barChart>`,
    500,
    300,
    title,
    '<c:style val="42"/>',
    {
      "ppt/theme/theme1.xml": Buffer.from(
        '<a:theme><a:themeElements><a:clrScheme><a:dk1><a:srgbClr val="101D38"/></a:dk1><a:lt1><a:srgbClr val="F6EFE8"/></a:lt1></a:clrScheme></a:themeElements></a:theme>',
      ),
    },
  );
  const { back, ink } = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing chart canvas context");
    const s = c.width / 720;
    const back = Array.from(ctx.getImageData(Math.round(50 * s), Math.round(72 * s), 1, 1).data);
    const title = ctx.getImageData(
      Math.round(250 * s),
      Math.round(42 * s),
      Math.round(85 * s),
      Math.round(18 * s),
    ).data;
    const ink = title.filter(
      (r, i, d) => i % 4 === 0 && r > 180 && (d[i + 1] ?? 0) > 180 && (d[i + 2] ?? 0) > 170,
    ).length;
    return { back, ink };
  });
  expect(back.slice(0, 3)).toEqual([16, 29, 56]);
  expect(ink).toBeGreaterThan(20);
  await captureSlide(page, info, 3385);
});
