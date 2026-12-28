import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2695 strict percent colors and line spacing match legacy XML units", async ({
  page,
}, info) => {
  const swatches = [
    '<a:scrgbClr r="0%" g="50%" b="0%"/>',
    '<a:srgbClr val="FF0000"><a:alpha val="50%"/></a:srgbClr>',
    '<a:schemeClr val="accent2"><a:lumMod val="60%"/><a:lumOff val="40%"/></a:schemeClr>',
    '<a:schemeClr val="accent2"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr>',
  ]
    .map((color, i) => shape(40 + i * 100, 40, `<a:solidFill>${color}</a:solidFill>`))
    .join("");
  const label = (x: number, spacing: string) =>
    shape(x, 180, "", "rect", 120, 150).replace(
      "</p:sp>",
      `<p:txBody><a:bodyPr/><a:p><a:pPr><a:lnSpc><a:spcPct val="${spacing}"/></a:lnSpc></a:pPr><a:r><a:rPr sz="2400"/><a:t>FIRST</a:t></a:r><a:br/><a:r><a:rPr sz="2400"/><a:t>SECOND</a:t></a:r></a:p></p:txBody></p:sp>`,
    );
  const canvas = await openSlide(page, swatches + label(40, "150%") + label(240, "150000"));
  const colors = await canvas.evaluate(pixels, [
    [80, 80],
    [180, 80],
    [280, 80],
    [380, 80],
  ]);
  expect(colors[0]).toEqual([0, 188, 0, 255]);
  expect(colors[1]?.[1]).toBeGreaterThan(120);
  expect(colors[1]?.[1]).toBeLessThan(135);
  expect(colors[2]).toEqual(colors[3]);
  const ranges = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing slide canvas");
    const s = c.width / 720;
    return [40, 240].map((x) => {
      const img = ctx.getImageData(
        Math.round(x * s),
        Math.round(180 * s),
        Math.round(119 * s),
        Math.round(130 * s),
      );
      const rows: number[] = [];
      for (let y = 0; y < img.height; y++) {
        for (let j = 0; j < img.width; j++) {
          if ((img.data[(y * img.width + j) * 4] ?? 255) < 90) {
            rows.push(y / s);
            break;
          }
        }
      }
      return (rows.at(-1) ?? 0) - (rows[0] ?? 0);
    });
  });
  expect(ranges[0]).toBeGreaterThan(40);
  expect(Math.abs((ranges[0] ?? 0) - (ranges[1] ?? 0))).toBeLessThan(2.1);
  await captureSlide(page, info, 2695);
});
