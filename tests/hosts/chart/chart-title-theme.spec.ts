import { expect, test } from "@playwright/test";
import { chartSeries, openChart } from "./chart-fixture";

test("#3749 uses the owning slide's theme in rich chart title runs only", async ({ page }) => {
  const title =
    '<c:title><c:tx><c:rich><a:p><a:r><a:rPr b="1" sz="2300"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:rPr><a:t>Theme color</a:t></a:r><a:r><a:rPr sz="2300"><a:solidFill><a:srgbClr val="0A7D37"/></a:solidFill></a:rPr><a:t> Direct color</a:t></a:r></a:p></c:rich></c:tx></c:title>';
  const theme =
    '<a:theme><a:themeElements><a:clrScheme><a:accent2><a:srgbClr val="BD208E"/></a:accent2></a:clrScheme></a:themeElements></a:theme>';
  const canvas = await openChart(
    page,
    `<c:barChart>${chartSeries([2, 4], "135DC1")}</c:barChart>`,
    500,
    290,
    title,
    "",
    { "ppt/theme/theme1.xml": new TextEncoder().encode(theme) },
  );
  const inks = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const s = c.width / 720;
    const pixels = ctx.getImageData(40 * s, 40 * s, 500 * s, 35 * s).data;
    let scheme = 0;
    let direct = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const rgb = (pixels[i] ?? 0) * 65536 + (pixels[i + 1] ?? 0) * 256 + (pixels[i + 2] ?? 0);
      scheme += Number(rgb === 0xbd208e);
      direct += Number(rgb === 0x0a7d37);
    }
    return { scheme, direct };
  });
  expect(inks.scheme).toBeGreaterThan(15);
  expect(inks.direct).toBeGreaterThan(15);
});
