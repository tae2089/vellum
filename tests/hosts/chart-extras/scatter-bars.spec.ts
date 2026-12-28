import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { chartSlide, chartXml } from "./chart-deck";

const numbers = (tag: string, values: number[]) =>
  `<c:${tag}><c:numLit><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numLit></c:${tag}>`;

test("#3732 PPTX scatter draws horizontal error bars", async ({ page: p }, info) => {
  const bars =
    '<c:errBars><c:errDir val="x"/><c:errValType val="fixedVal"/><c:val val="1"/><c:spPr><a:ln w="38100"><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></a:ln></c:spPr></c:errBars>';
  const plot = `<c:scatterChart><c:ser><c:idx val="0"/><c:order val="0"/>${bars}${numbers("xVal", [2, 5, 8])}${numbers("yVal", [4, 7, 5])}</c:ser><c:axId val="1"/><c:axId val="2"/></c:scatterChart>`;
  const slide = chartSlide(chartXml(plot));
  await openSlide(p, slide.tree, slide.files);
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
  await captureSlide(p, info, 3732);
});
