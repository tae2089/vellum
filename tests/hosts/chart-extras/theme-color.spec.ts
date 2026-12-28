import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { chartSlide, chartXml, lineChart, series } from "./chart-deck";

test("#3731 PPTX trendline takes its theme color", async ({ page: p }, info) => {
  const trend =
    '<c:trendline><c:spPr><a:ln w="50800"><a:solidFill><a:schemeClr val="accent6"/></a:solidFill></a:ln></c:spPr><c:trendlineType val="linear"/></c:trendline>';
  const months = ["Jan", "Feb", "Mar"];
  const plot = lineChart(
    series(0, "North", months, [8, 14, 11]).replace("</c:ser>", `${trend}</c:ser>`),
  );
  const slide = chartSlide(chartXml(plot));
  await openSlide(p, slide.tree, {
    ...slide.files,
    "ppt/theme/theme1.xml":
      '<a:theme><a:themeElements><a:clrScheme><a:accent6><a:srgbClr val="FF00FF"/></a:accent6></a:clrScheme></a:themeElements></a:theme>',
  });
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
        let count = 0;
        for (let i = 0; i < (data?.length ?? 0); i += 4) {
          if ((data?.[i] ?? 0) > 220 && (data?.[i + 1] ?? 255) < 60 && (data?.[i + 2] ?? 0) > 220) {
            count += 1;
          }
        }
        return count;
      }),
    )
    .toBeGreaterThan(100);
  await captureSlide(p, info, 3731);
});
